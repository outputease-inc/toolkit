"use strict";
/**
 * Looks for secrets in what git is about to take from this repository, or to publish.
 *
 *   node .outputease-workflow/secret-scan.cjs tree       everything that is not committed yet
 *   node .outputease-workflow/secret-scan.cjs staged     what the next commit takes
 *   node .outputease-workflow/secret-scan.cjs commits    the commits that origin does not have
 *
 * It prints a line for each file with something in it, and never the secret itself:
 *
 *   src/client.ts  [GitHub token, password]
 *
 * In `commits` the id of the commit stands in front. The last line is always the result:
 *
 *   RESULT: clean               everything was read, and nothing was found (exit status 0)
 *   RESULT: 2 to look at        so many are above, of a long list only the first (exit status 1)
 *   RESULT: did not run, why    not everything was read; what it found is above (exit status 2)
 *
 * Only added lines count, because a line that a change takes out puts nothing into git. It writes
 * nothing and never uses the network: `commits` goes by what the last fetch knew of origin.
 * It needs git 2.13 and Node.js 20 or newer (or Bun), and no package.
 *
 * To teach it a new kind of key, add a line to KINDS.
 */
const { spawn } = require("node:child_process");
const { createReadStream, existsSync, lstatSync, openSync, readlinkSync } = require("node:fs");
const { basename, join } = require("node:path");

// ---------------------------------------------------------------------------------------------
// Keys with a shape of their own
// ---------------------------------------------------------------------------------------------

/**
 * The kinds: a name, the shape, and for some a test that the random part has to pass as well.
 *
 * The random part is what stands in ( ), or else the whole. A stand-in like `your-key-here` does not
 * count (see isStandIn), nor does a shape with a letter or a digit right in front of it. Where
 * something follows a repeat, give the repeat a limit: without one a long line takes minutes. All
 * shapes are also joined to one pattern, so a row cannot use a back reference.
 */
const KINDS = [
  ["sk- key", /sk-([\w-]{20,400})/i, hasDigit], // OpenAI, Anthropic, OpenRouter and others
  ["Stripe key", /[rs]k_(?:org_)?(?:live|test)_([a-z0-9]{16,})/i],
  ["webhook signing secret", /whsec_([A-Za-z0-9+/=]{24,})/],
  ["GitHub token", /(?:gh[oprsu]_|github_pat_)(\w{36,})/],
  ["GitLab token", /gl(?:pat|dt|rtr?|cbt|ptt|ft|imt|agent|wt|oas|soat|ffct)-([\w-]{20,})/],
  ["GitLab token", /GR1348941([\w-]{20,})/],
  ["AWS access key", /A(?:KIA|SIA|BIA|CCA)([A-Z2-7]{16})(?![A-Za-z0-9])/],
  ["AWS access key", /[a-z]{0,20}secret_?access_?key\W{1,20}([a-z0-9/+]{40})(?![a-z0-9/+])/i],
  ["AWS access key", /[a-z]{0,20}aws_?secret_?key\W{1,20}([a-z0-9/+]{40})(?![a-z0-9/+])/i],
  ["AWS access key", /ABSK([A-Za-z0-9+/]{100,})/], // Bedrock
  ["AWS session token", /(?:IQoJb3JpZ2lu|F[Qw]oGZXIvYXdz)([A-Za-z0-9+/]{100,})/],
  ["AWS session token", /[a-z]{0,20}session_?token\W{1,20}([a-z0-9+/]{100,})/i],
  ["Google key", /(?:AQ\.|GOCSPX-|ya29\.)([\w-]{24,})/],
  ["Azure key", /(?:Account|SharedAccess)Key=(?!Eby8vdM02x)([A-Za-z0-9/+]{40,})/], // not the emulator's
  ["Azure key", /azconfig\.io;Id=[^;]{1,100};Secret=([A-Za-z0-9/+]{40,})/],
  ["Azure key", /[\w~.]{3}\dQ~([\w~.-]{31,})/],
  ["Azure key", /(\w{76})AZDO\w{4}(?!\w)/], // Azure DevOps
  ["Slack token", /(?:xox[a-z]|xapp|xwfp)-(\d[A-Za-z0-9-]{15,})/],
  ["Slack token", /xoxd-([\w%+/=-]{40,})/],
  ["Slack webhook", /hooks\.slack(?:-gov)?\.com\/(?:services|workflows|triggers)\/([\w/+-]{40,})/],
  ["Discord token", /[MNO][\w-]{23,27}\.[\w-]{6}\.([\w-]{27,38})(?![\w-])/],
  ["Discord webhook", /discord(?:app)?\.com\/api\/(?:v\d\d?\/)?webhooks\/\d{17,20}\/([\w-]{60,})/],
  ["Telegram token", /(?:bot)?\d{8,10}:AA([\w-]{33})(?![\w-])/],
  ["Hugging Face token", /(?:hf|api_org)_([A-Za-z0-9]{34,})/],
  ["Supabase key", /(?:sb_secret|sbp)_([\w-]{30,})/],
  ["Supabase key", /eyJ[\w-]{10,200}\.(eyJ[\w-]{10,2000})\.[\w-]{10,}/, opensSupabase],
  ["Vercel token", /vc[aikpr]_([\w-]{50,})/],
  ["Vercel token", /vercel_blob_rw_(\w{40,})/],
  ["Netlify token", /nf[bcopu]_([A-Za-z0-9]{36})(?![A-Za-z0-9])/],
  ["Cloudflare token", /cf(?:ut|at|k|ast|oat)_([A-Za-z0-9]{40,})/],
  ["Cloudflare token", /v1\.0-[0-9a-f]{24}-([0-9a-f]{140,})/],
  ["Fly.io token", /(?:fo1_|fm1[ar]_|fm2_)([\w+/-]{43,})/],
  ["DigitalOcean token", /do[oprs]_v1_([0-9a-f]{64})/],
  ["Databricks token", /dapi([0-9a-f]{32})(?![A-Za-z0-9])/],
  ["database service key", /napi_([a-z0-9]{60,})/], // Neon
  ["database service key", /pscale_(?:pw|tkn|oauth)_([\w.-]{32,})/], // PlanetScale
  ["npm token", /npm_([A-Za-z0-9]{36})(?![A-Za-z0-9])/],
  ["PyPI token", /pypi-([\w-]{50,})/],
  ["Docker token", /dckr_[op]at_([\w-]{27,})/],
  ["SendGrid key", /SG\.[\w-]{20,24}\.([\w-]{39,50})/],
  ["Resend key", /re_([A-Za-z0-9]{8}_[A-Za-z0-9]{24})(?![A-Za-z0-9])/],
  ["Mailgun key", /(?<!-)key-([0-9a-f]{32})(?![0-9a-z-])/],
  ["Mailgun key", /(?<!-)([0-9a-f]{32}-[0-9a-f]{8}-[0-9a-f]{8})(?![0-9a-z-])/],
  ["Twilio key", /SK([0-9a-f]{32})(?![A-Za-z0-9])/],
  ["Twilio token", /AC[0-9a-f]{32}["'`]?[\s:,]{1,3}["'`]?([0-9a-f]{32})(?![A-Za-z0-9])/],
  ["Linear key", /lin_(?:api|oauth|wh)_([A-Za-z0-9]{32,})/],
  ["Notion token", /ntn_([A-Za-z0-9]{40,})/],
  ["Notion token", /secret_([A-Za-z0-9]{43})(?![A-Za-z0-9_])/],
  ["Airtable token", /pat[A-Za-z0-9]{14}\.([0-9a-f]{64})(?![A-Za-z0-9])/],
  ["Postman key", /PMAK-([0-9a-f]{24}-[0-9a-f]{34})/],
  ["Sentry token", /sntry[a-z]_([\w+/=-]{40,})/],
  ["Grafana token", /glsa_([A-Za-z0-9]{32})_[0-9A-Fa-f]{8}/],
  ["Grafana token", /glc_([A-Za-z0-9+/]{32,})/],
  ["New Relic key", /NR(?:AK-([0-9A-Z]{27})|I[IQ]-([\w-]{32}))/],
  ["New Relic key", /NR(?:AA-([0-9a-f]{27})|RA-([0-9a-f]{42}))/],
  ["New Relic key", /([0-9a-z]{6}[0-9a-fA-F]{30})NRAL/],
  ["Doppler token", /dp\.(?:pt|ct|st|sa|said|scim|audit)\.(?:[\w-]{2,35}\.)?([A-Za-z0-9]{40,})/],
  ["AI service key", /gsk_([A-Za-z0-9]{50,})/], // Groq
  ["AI service key", /xai-(\w{70,})/],
  ["AI service key", /pplx-([A-Za-z0-9]{40,})/], // Perplexity
  ["AI service key", /r8_([\w-]{37})(?![\w-])/], // Replicate
  ["Shopify token", /shp(?:at|ca|pa|ss)_([0-9A-Fa-f]{32})/],
  ["Square token", /sq0(?:atp-[\w-]{22}|csp-[\w-]{43})/],
  ["Square token", /(?<![\w+/-])EAAA([\w-]{60})(?![\w+/=-])/],
  ["Atlassian token", /AT[AC]TT3([\w=-]{50,})/],
  ["Vault token", /hv[sbr]\.([\w-]{24,})/],
  ["Terraform token", /[A-Za-z0-9]{14}\.atlasv1\.([\w-]{60,})/],
  ["Figma token", /figd_([\w-]{40,})/],
  ["PostHog key", /phx_([A-Za-z0-9]{40,})/],
  ["Mapbox secret token", /sk\.(eyJ[\w-]{20,})/],
  ["age key", /AGE-SECRET-KEY-1([0-9A-Z]{50,})/],
  ["private key", /PuTTY-User-Key-File-\d: (?:ssh|ecdsa)-/],
  ["private key", /LS0tLS1CRUdJTi(?:BQUklWQ|BSU0EgUFJJ|BPUEVOU1NI|BFQyBQUklW|BFTkNSWVBUR)/], // in Base64
  // The text of a key file, which can stand line by line in quotes.
  ["private key", /(M(?:[A-H][\w+/]|I[GHI])[\w+/]{25})/, startsPrivateKey],
  ["private key", /b3BlbnNzaC1rZXktdjE[\w+/]{16}/], // OpenSSH
  ["private key", /DEK-Info: ?[A-Z0-9-]{3,20},([0-9A-Fa-f]{16})/],
];

/**
 * The first line of a key file. Code that only names this line goes on with a quote, a dot, a
 * bracket or the like.
 */
const KEY_FILE =
  /-{5}BEGIN (?:[A-Z0-9]{1,20} ){0,4}PRIVATE KEY(?: BLOCK)?-{5}(?!(?:\s|\\n){0,200}(?:x{4}|["'`)/\]|<*]|\\(?![nr])|\.{2}|\u2026|-{5}))/i;

/** The start of a line or a word, also in a text like `a\nKEY`, `u%3DKEY` and `\u003dKEY`. */
const EDGE = "(?<![A-Za-z0-9](?<!\\\\[nrt]|%[0-9A-Fa-f]{2}|\\\\u00[0-9A-Fa-f]{2}))";
/** `{20,}` gets an end here, because a match of some million signs is too much for the engine. */
const atEdge = (source, flags) =>
  new RegExp(`${EDGE}(?:${source.replaceAll(",}", ",2000}")})`, flags);
const SHAPES = KINDS.map(([kind, shape, alsoHolds = () => true]) => ({
  kind,
  shape: atEdge(shape.source, `g${shape.flags}`),
  alsoHolds,
}));
/** All shapes in one for each set of flags, to pass quickly over the lines that hold none. */
const ANY_SHAPE = [...new Set(KINDS.map(([, shape]) => shape.flags))].map((flags) => {
  const shapes = KINDS.map(([, shape]) => shape).filter((shape) => shape.flags === flags);
  return atEdge(shapes.map(({ source }) => source).join("|"), flags);
});

/** Like `matchAll`, but cheap for the many lines without a match. */
function matchesOf(text, pattern) {
  return text.search(pattern) < 0 ? [] : text.matchAll(pattern);
}

function kindsByShape(text) {
  const kinds = [];
  if (ANY_SHAPE.some((any) => any.test(text))) {
    kinds.push(...SHAPES.filter((shape) => holds(text, shape)).map(({ kind }) => kind));
  }
  if (KEY_FILE.test(text)) kinds.push("private key");
  return kinds;
}

function holds(text, { shape, alsoHolds }) {
  for (const match of text.matchAll(shape)) {
    const random = match.slice(1).find(Boolean) ?? match[0];
    if (!isStandIn(random) && alsoHolds(random)) return true;
  }
  return false;
}

/**
 * A list that opens with the version 0 or 1 and goes on with an identifier, a number or the key itself, or a
 * list that opens with a way to lock a key with a password: PKCS #1, SEC 1, PKCS #8. No certificate and no
 * public key looks like that, and the description of a curve is left out.
 */
const LIST = "30(?:[0-7].|81..|82.{4})";
const PRIVATE_KEY_BYTES = new RegExp(
  `^${LIST}(?:02010[01](?:${LIST}(?=06)(?!06072a8648ce3d01)|02|04[1-7].)|` +
    "30..06(?:092a864886f70d0105|0a2a864886f70d010c01))",
);
/** A public key, or a certificate: a list that opens with a list, with an identifier or a version in it. */
const PUBLIC_KEY_BYTES = new RegExp(`^${LIST}${LIST}(?:06|a003020102)`);

/** Whether a text in Base64 is the start of a private key, of whatever kind. */
function startsPrivateKey(text) {
  return PRIVATE_KEY_BYTES.test(bytesOf(text));
}

function bytesOf(text) {
  return Buffer.from(text.slice(0, 80), "base64").toString("hex");
}

function hasDigit(text) {
  return /\d/.test(text);
}

/** What a JSON Web Token says of itself, from its middle part. */
function claimsOf(payload = "") {
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) ?? {};
  } catch {
    return {};
  }
}

/** Supabase's `service_role` key opens everything, except the one of its demo, which all have. */
function opensSupabase(payload) {
  const { role, iss } = claimsOf(payload);
  return role === "service_role" && iss !== "supabase-demo";
}

/** A run of one letter is one, but not of A: a token of X starts with those, zeros in Base64. */
const STAND_IN =
  /(?!A)(.)\1{6}|\*{3}|\.{3}|012345|123456|abcdef|qwerty|example|sample|placeholder|change.?me|replace|redacted|insert|foobar/i;
/** Short words turn up in a random key by chance, so they count only where a word can stand. */
const SHORT_STAND_IN =
  /x{5}|(?<![a-z])(?:your|(?:dummy|fake|test|mock|demo|todo|none|null|here|x{4})(?![a-z0-9]))/i;
const JOINED_WORDS = /^[a-z]{2,15}(?:[-_][a-z]{2,15})+[-_]?\d{0,3}$/;

/** Text that holds the place of a key: `your-key-here`, `xxxxxxxx`, `a-few-words-1`. */
function isStandIn(value) {
  const start = value.slice(0, 64); // enough to know one, and too little to meet one by chance
  if (STAND_IN.test(start) || SHORT_STAND_IN.test(start)) return true;
  return JOINED_WORDS.test(start) || isMonotonous(start);
}

function isMonotonous(value) {
  return new Set(value.toLowerCase()).size < 6;
}

// ---------------------------------------------------------------------------------------------
// Values that only their name gives away
// ---------------------------------------------------------------------------------------------

const PASSWORD_NAME =
  "pass(?:word|wd|phrase|code)|(?<!by|com|tres|over|under|sur)pass(?![a-z])|pwd|(?<![a-z])pw(?![a-z])";
const KEY_NAME = [
  "(?:api|auth|access|secret|private|encryption|signing|account|master|service[-_.]?role)[-_.]?key",
  "(?:api|auth|access|refresh|bearer|bot|deploy)[-_.]?token",
  "(?:client|app|api|auth|jwt|session|cookie|webhook|signing|oauth|consumer|shared)[-_.]?secret",
  "(?<=:)_auth", // in the settings of npm
].join("|");
/** A word of one's own after the name of a key: `API_KEY_TEST`, `CLIENT_SECRET_GOOGLE`. */
const OWN_WORD = "(?:_(?!id|hash|finger|publi|pass|pwd?)[a-z]{2,12})?";
/** The end of many other names: see `canBeLoose`. */
const LOOSE_NAME = "secret|token|key";
/** What may follow a name: `API_KEY_PROD`, `password2`, `SECRET_KEY_BASE`. */
const STAGE = "(?:[-_.]?(?:prod(?:uction)?|live|staging|dev|base(?:64)?|v?\\d{1,2}))?";
const GAP = "\\s{0,80}";
const BOLD = "(?:\\*\\*)?";
/** The type in `name: Type = value`. */
const TYPE = `:${GAP}[&a-z_](?:[a-z_&' ?|<>.![\\]]|(?<=u)8|(?<=int|auth|base)\\d{1,3}){0,40}`;
/** The same in Go and C#: `name Type = "value"`, `Name { get; set; } = "value"`. */
const BARE_TYPE = "(?<=\\s)(?:[a-z_*.]{1,30}|\\{[a-z; ]{3,40}\\})\\s{1,4}";
/** In front of a `=` that sets a name only where it has no value: `||=`, `??=`, and `?=` in a Makefile. */
const ONLY_IF_NONE = "(?:\\|\\||\\?{1,2})?";
/**
 * What may stand between a name and its value: `name: value`, `name = value`, `name: Type = value`,
 * `name ||= "value"`, `name === "value"`, `<name>value`, `name || "value"`, `name("value")`,
 * `| name | value |`, `${name:-value}`, `**name:** value`, `("name", "value")`, `"name", "value": "value"`,
 * `key="name" value="value"`
 * and `--name value`. A type needs a space or a quote beside its `=`, because `name: abc=def` is a value,
 * and a digit only as in `u8`, `Uint8Array`, `OAuth2Token` and `Base64`, because a value can end in `=` too.
 */
const BETWEEN = [
  `(?:\\\\{0,3}["'\`])?\\]?${BOLD}${GAP}(?:` +
    `${TYPE}(?:\\s=(?![=>])|=(?=\\s{0,9}["'\`]))|${BARE_TYPE}=(?=\\s{0,9}["'\`])|` +
    `:=|=>|${ONLY_IF_NONE}=(?!=)|[!=]{1,2}=(?!=)|:-|:(?!:)|>|\\|{1,2}|\\?\\?|\\()${BOLD}${GAP}`,
  `["'\`](?:${GAP},(?:\\s{0,9}["']?value["']?\\s{0,9}[:=])?|\\s{1,9}value=)${GAP}`,
  "(\\s{1,80})",
].join("|");
/** A call that only wraps the text: `Buffer.from("...")`, `String::from("...")`, `[]byte("...")`. */
const WRAPPER =
  "(?:[\\w.:]{0,30}(?:from|hex|hexlify|atob|decode|decodestring|some|secretstr|field)|\\[\\]byte)" +
  "\\((?:default=)?";
/** What may stand right before a quote: `b"..."`, `\\"...`, `r#"..."#`, and two more of it, `"""..."""`. */
const BEFORE_QUOTE = `[a-z@$]{0,2}#{0,2}\\\\{0,3}(?:""(?="))?`;
/**
 * Groups: password name, key name, loose name, space, quote, value in quotes, value without.
 * The value stands in a look-ahead, so that a name inside it is found too.
 */
const NAMED = new RegExp(
  `(?:(${PASSWORD_NAME})|(${KEY_NAME})${OWN_WORD}|(${LOOSE_NAME}))${STAGE}(?:${BETWEEN})` +
    `(?=(?:${WRAPPER}|${BEFORE_QUOTE})(["'\`])((?:(?!\\5).){0,600})|([^\\s"'\`<>]{1,600}))`,
  "gi",
);
const NAMED_HERE = new RegExp(NAMED.source, "iy");
/** What stands right before a text that is only taken where something else is empty. */
const ELSE = [
  "\\|\\||\\?\\?|\\?:|\\bor\\b|\\belse\\b|\\s:|unwrap_or(?:_else)?\\((?:\\|_?\\|)?",
  // A call that looks up a setting: `getenv("NAME", "...")`, `config("NAME", default="...")`
  "(?:env\\w{0,20}|config|settings?|fetch|\\.str(?:ing)?|" +
    "(?<![a-z])get_?(?:attr|str(?:ing)?|property|value|option|setting|config|ordefault)?)" +
    `(?:<[\\w?]{1,20}>)?\\((?:[\\w."']{1,40},)?\\s{0,9}["'\`][\\w.:-]{1,60}["'\`]\\s{0,9},` +
    "(?:\\s{0,9}(?:default|fallback)\\s?[=:])?",
].join("|");
/**
 * What may stand in front of that: no other name with its sign, apart from one in the closed argument of a
 * call that has no such text itself (`load({ name: "gemini" }) || "..."`), no `=` but that of a comparison,
 * and no comma but that of an empty default.
 */
const FIRST_CHOICE = `(?:[^=;,{]|={2,3}(?!=)|(?<=[!<>])=(?!=)|\\{(?!\\s{0,9}["']?[$\\w-]{1,60}["']?\\s?:(?![:=-])(?!(?:(?!\\b(?:or|else)\\b)[^{}=;,|?]){0,100}\\}\\s?\\)))|,\\s?(?:""|''|(?:none|nil|null)\\b)){0,160}?`;
/** A bracket around such a text: `("...")`, `String("...")`. */
const OPEN = "(?:(?:string|str)?\\(\\s?)?";
/**
 * A name, its sign, and all that stands between them and such a text: `API_KEY = env.GEMINI || "..."`,
 * `API_KEY=${GEMINI:-...}`. Group: the name with its sign.
 */
const FALLBACK = new RegExp(
  `((?:${PASSWORD_NAME}|(?:${KEY_NAME})${OWN_WORD}|${LOOSE_NAME})${STAGE}["'\`]?\\]?${GAP}` +
    `(?:(?:${TYPE}(?=\\s=)|${BARE_TYPE}(?==))${GAP})?(?::=|=>|${ONLY_IF_NONE}=(?![=~])|:(?![:=-]))${GAP}(?!\\s))` +
    `${FIRST_CHOICE}(?:(?:${ELSE})${GAP}${OPEN}(?=(?:${WRAPPER}|${BEFORE_QUOTE})(?:"(?!")|'(?!')|\`))|:[-=](?=["'\`]?[^\\s"'\`$}]))`,
  "gi",
);
/** The name of a key up to the `=` that sets it. */
const SETS_A_KEY =
  `(?:${KEY_NAME})${OWN_WORD}${STAGE}["'\`]?\\]?${GAP}` +
  `(?:(?:${TYPE}(?=\\s=)|${BARE_TYPE}(?==))${GAP})?(?::|${ONLY_IF_NONE})=(?![=~>])`;
const KEY_IS_SET = new RegExp(SETS_A_KEY, "gi");
/** Where a line goes on with the next one, whatever that starts with, and where a line goes on with the last. */
const ENDS_OPEN = /[+?:\\]$|=>$|\|\|$|&&$|\b(?:or|else)$|\s[=.]$|(?:\|\||\?\?)=$/i;
const STARTS_OPEN =
  /^\s*(?:[{[(]\s*$|\?|:(?!:)|\|\||&&|\+|or\b|\.(?:or|unwrap_or|default|get_?or)\w*\()/i;
/** What goes on with the value behind the end of a call: `) || "..."`, `).catch(() => "...")`. */
const GOES_ON_BEHIND = new RegExp(`${STARTS_OPEN.source}|^\\.catch\\(`, "i");
/** The other branch: of the value where that has one, and else of the code around it. */
const STARTS_WITH_ELSE = /^\s*else\b/i;
const HAS_BRANCHES = /\b(?:if|case)\b|[=(]\s*unless\b|^guard\b/i;
/** The texts in quotes. */
const TEXTS = /(["'`])(?:(?!\1)[^\\]|\\.)*\1/g;
/** A line that sets something itself. Not `cached ??= "..."`, whose value the name above gets too. */
const SETS_ITSELF = /^\s*[\w.-]{1,80}\s*=(?![=>])/;
/** What a function gives back: `return "..."`, `return env.GEMINI || "..."`, `if (x) return "..."`, `_ => "..."`. */
const GIVES_BACK =
  /^\s*(?:(?:(?:if|else|case|default)\b.{0,200}?\b)?return\b(?:[^("'`]*|.*(?:\|\||\?\?|[?:]|\bor)\s*)|[\w()|\s]{1,40}[=-]>\s*)?["'`]/;
const COMMENT_LINE = /^\s*(?:#(?!\w)|\/\/|\/?\*|$)/;
/**
 * A comment behind code, and the texts, in which nothing is a comment. In a shell `--` stands before a command,
 * which can close a bracket: `$(ssh ai -- cat key)`. A text there, as in `-- 'old')`, is an old value, unless `$(`
 * is open.
 */
const REMARK =
  /(["'`])(?:(?!\1)[^\\]|\\.){0,600}\1|(?<=\S\s{1,9})(?:\/\*.*?(?:\*\/|$)|(?:#|\/\/|--(?<!\$\([^)]{0,200})\s(?![^(]*[^\s("'`]{2}\))).*$)/g;
/** A line of code in a notebook: `"API_KEY = pick(\n",`. */
const NOTEBOOK_LINE = /^\s*"(.*?)(?:\\n)?",?\s*$/;
/** A text in quotes, a space, a bracket, a sign that can end the value, or types: `<string, string>`. */
const PART =
  /(["'`])((?:(?!\1)[^\\]|\\.){0,600})\1|<[\w\s,.&?|[\]]{1,60}>(?=[\s({[])|[\s()[\]{},;]/g;
/** The end of a line whose value stands on the next one: `apiKey =`, `"apiKey":`. */
const NAME_AT_END = new RegExp(
  `[\\w.-]{0,60}(?:${PASSWORD_NAME}|${KEY_NAME}|${LOOSE_NAME})${STAGE}["']?\\s*(?::\\s*\\w+\\s*)?(?::|${ONLY_IF_NONE}=)$`,
  "i",
);

/** `name: DB_PASSWORD` with `value: ...` on the line below, as in the files of Kubernetes. */
const NAME_LINE =
  /^[\s-]{0,80}["']?name["']?\s{0,80}[:=]\s{0,9}["']?([\w.-]{1,100})["']?,?\s{0,9}$/i;
const VALUE_LINE = /^\s{0,80}["']?value["']?\s{0,80}[:=]\s{0,9}/i;

const STARTS_WITH_TEXT = /^\s*["'`]/;
/** A line with such a text, but not one that sets something itself (`other: x or "..."`), or a row of a table. */
const HAS_FALLBACK = new RegExp(
  `^\\s*(?!\\s|\\|(?!\\|)|(?:-\\s+)?[\\w.-]+\\s?:(?!:))${FIRST_CHOICE}(?:${ELSE})${GAP}${OPEN}["'\`]`,
  "i",
);

/** A line that can end in a name and a colon, and still gives nothing to that name. */
const ASKS_OR_TELLS = /^\s*(?:(?:case|class|elif|except|for|if|while|with)\b|#|\/\/|\*)/;

/** A line, with the name of its value in front when that stands on the line before. */
function withName(line, previous) {
  const name = VALUE_LINE.test(line) && NAME_LINE.exec(previous)?.[1];
  if (name) return `${name}: ${line.replace(VALUE_LINE, "")}`;
  const before = previous.slice(-200).trimEnd();
  if (!/[:=]$/.test(before)) return line;
  // A line that ends in `=` always sets its name: `#apiKey =`, `if (!apiKey) apiKey =`.
  const sets = before.endsWith("=") || !ASKS_OR_TELLS.test(previous);
  const goesOn = sets && HAS_FALLBACK.test(line);
  if (!goesOn && !STARTS_WITH_TEXT.test(line)) return line;
  const end = NAME_AT_END.exec(before)?.[0];
  return end ? `${end} ${line.trimStart()}` : line;
}

/**
 * Gives for each line of a file, in order, the texts to judge. `alone` is the line as `withName` has it. Where the
 * value of a key began further up and goes on in the line, `joined` has the `start`, which is the name with what it
 * is set to so far (`API_KEY = pick(`), and `added`, the text of the line.
 */
function joiner(file) {
  const isNotebook = file.endsWith(".ipynb");
  let previous = "";
  // The values that go on, each in the value of the one before. Code that is commented out has its own.
  let inCode = [];
  let inRemarks = [];
  return (line) => {
    const alone = withName(line, previous);
    previous = line;
    const whole = line.replace(/\r$/, "");
    const code = isNotebook ? whole.replace(NOTEBOOK_LINE, (_, text) => unescaped(text)) : whole;
    const isRemark = COMMENT_LINE.test(code);
    const starts = (isRemark ? inRemarks : inCode).filter((start) => goesOn(start, code));
    const parts = starts.length > 0 && code.length <= MOST_OF_LINE ? partsOf(code) : undefined;
    const after = starts.map((start) => parts && nextStart(start, code, parts));
    // A line that ends one value can go on with the one around it: `), default="...")`.
    const isEnd = /^\s*[)\]}]/.test(code);
    const judged = starts
      .slice(Math.max(0, after.findLastIndex(Boolean)))
      .map((start) => (isEnd && start !== starts.at(-1) ? withoutKeys(start) : start));
    // A comment in the value of a key can be its old value.
    if (isRemark) judged.push(...inCode.filter((start) => goesOn(start, code)).slice(-1));
    const next = [...after, ...startsOf(code)].filter(Boolean).slice(-MOST_STARTS);
    // A comment ends nothing in the code around it, but code ends the comment.
    if (!isRemark) inCode = next;
    inRemarks = isRemark ? next : [];
    if (!/\S{8}/.test(code)) return { alone, joined: [] };
    const added = code.trimStart().slice(0, MOST_OF_LINE);
    const joined = judged
      .filter((start) => isValue(start, code))
      .map((start) => ({ start, added }));
    return { alone, joined };
  };
}

const unescaped = (text) => text.replace(/\\(["'])/g, "$1");

/** How much of a line is looked at for a start, how long that can get, and how many brackets can be open in it. */
const MOST_OF_LINE = 1000;
const MOST_OF_START = 300;
const MOST_OPEN = 12;
/** How many of them can be open, each in the value of the one before. */
const MOST_STARTS = 3;

/**
 * The names of keys that a line sets, each with what it is set to so far, where that can go on: `API_KEY = pick(`.
 * With `guard` in front, because the value has a branch then.
 */
function startsOf(line) {
  if (!line.includes("=") || !/key|token|secret|_auth/i.test(line)) return [];
  const text = withoutRemark(line.slice(-MOST_OF_LINE));
  return [...matchesOf(text, KEY_IS_SET)].slice(-MOST_STARTS).map(({ 0: name, index }) => {
    const inFront = /(?:\bguard (?:let|var) )?[?&]?[\w.-]{0,60}$/.exec(text.slice(0, index))[0];
    const none = { name: inFront + name, levels: [{ text: "" }] };
    return extended(none, text.slice(index + name.length));
  });
}

/** A line without its comment, and only the brackets of that. */
function partsOf(line) {
  const text = withoutRemark(line);
  const brackets = [...text.matchAll(PART)].map(([part]) => (DEPTH[part] ? part : ""));
  return { text, brackets: brackets.join("") };
}

function nextStart(start, line, { text, brackets }) {
  const isWhole =
    GIVES_BACK.test(line) ||
    !isInBody(start, start.levels, line) ||
    (isValue(start, line) && !OPENS_AGAIN.test(text));
  if (isWhole) {
    // In a map without commas the name of another key would keep all that follows for itself.
    const isInMap = start.levels.at(-1).text.startsWith("{") && text.includes("=");
    return extended(start, ` ${isInMap ? text.replace(KEY_IS_SET, withoutKey) : text}`);
  }
  // Of the other lines of a function only the brackets count, and the `;` that ends one without `{`.
  const next = extended(start, ` ${brackets}`);
  return next?.levels.length === 1 && /;\s*$/.test(text) ? undefined : next;
}

const withoutRemark = (line) => line.replace(REMARK, (part, quote) => (quote ? part : ""));
/** A start in which the names of other keys have no say any more. */
const withoutKeys = ({ name, levels, text }) => ({
  name,
  levels,
  text: name + text.slice(name.length).replace(KEY_IS_SET, withoutKey),
});
/** `["api_key"] =` as `["item"] =`. */
const withoutKey = (name) => name.replace(/^.*?(?=["'`\]]|\s*[:=])/, "item");

/**
 * What a name is set to so far, with what a line adds to it, or nothing when that ends the value. `levels` has
 * the text at the end of each open bracket. What a comma ends in there has been judged, so it is left out.
 */
function extended({ name, levels: before }, added) {
  const levels = before.map((level) => ({ ...level }));
  let end = 0;
  for (const { 0: part, 2: value, index } of added.matchAll(PART)) {
    levels.at(-1).text += added.slice(end, index);
    end = index + part.length;
    if (!addPart(levels, part, value)) return undefined;
  }
  levels.at(-1).text += added.slice(end);
  const text = name + levels.map((level) => level.text).join("");
  if (levels.length > MOST_OPEN || text.length > MOST_OF_START) return undefined;
  return { name, levels, text: text.trimEnd() };
}

function addPart(levels, part, value) {
  const level = levels.at(-1);
  if (DEPTH[part] === 1) {
    const isBody = (part === "{" ? /(?:\)|=>)\s*$/ : /=>\s*$/).test(level.text);
    levels.push({ text: part, isBody });
    return true;
  }
  if (DEPTH[part] === -1) return closeLevel(levels, part);
  if (part === "," || part === ";") return endPart(levels, part);
  if (value !== undefined) {
    level.text += value.length > 40 || hasDigit(value) ? part[0] + part[0] : part;
  } else if (/\S/.test(part) || !level.text.endsWith(" ")) {
    level.text += part;
  }
  return true;
}

function closeLevel(levels, part) {
  const { text } = levels.pop();
  const level = levels.at(-1);
  if (!level) return false;
  const inside = text.length > 60 ? text[0] : text;
  // An empty map or list is a value, but an empty bracket is one only in a call.
  const isValue = part !== ")" && levels.length === 1 && !level.text.trim();
  if (inside.length > 1 || isValue || /\w$/.test(level.text)) level.text += inside + part;
  return true;
}

function endPart(levels, part) {
  const level = levels.at(-1);
  if (levels.length === 1 || (part === ";" && !level.text.startsWith("{"))) return false;
  if (part === ";") level.text = "{";
  else if (isPublicChoice(level.text)) level.text += part;
  else {
    // The first argument stays: with it, the next text is no longer what `getenv(` looks up.
    level.first ??= (/=|.{41}/.test(level.text) ? level.text[0] : level.text) + part;
    level.text = level.first;
  }
  return true;
}

/** Whether a line belongs to what stands above it. */
function goesOn({ text, levels }, line) {
  if (levels.length > 1) return true;
  if (STARTS_WITH_ELSE.test(line)) return HAS_BRANCHES.test(text);
  if (STARTS_OPEN.test(line)) return true;
  // `SECRET_KEY =` in a file of settings has no value.
  return ENDS_OPEN.test(text) && !SETS_ITSELF.test(line);
}

/** In the body of a function, or of an `if`, most lines have nothing to do with the name. */
function isValue(start, line) {
  // Behind the bracket that closes the body the value goes on: `}) || "..."`. But not in `}, ["..."])`.
  const [closing] = /^[\s)\]}]*(?![\s)\]},])/.exec(line) ?? [""];
  const closed = closing.replace(/\s/g, "").length;
  const levels = start.levels.slice(0, Math.max(0, start.levels.length - closed));
  if (!isInBody(start, levels, line) || GIVES_BACK.test(line)) return true;
  // A function without `{` gives that back: `() => load(...) || "..."`. But not `expect(...).toBe("...")`.
  const goesOnBehind = closed > 0 && GOES_ON_BEHIND.test(line.slice(closing.length));
  return goesOnBehind && !levels.some((level) => level.isBody);
}

function isInBody({ text }, levels, line) {
  if (levels.some((level) => level.isBody) || /=>\s*$/.test(levels.at(-1)?.text)) return true;
  // Swift's `guard let apiKey = env["AI"] else { return "..." }`
  const isElse = STARTS_WITH_ELSE.test(line) || levels.at(-1)?.text.startsWith("{");
  return Boolean(isElse) && text.startsWith("guard ") && !/\breturn\b/.test(line);
}

/** Where the end of a body starts another one: `} else if (x) {`, `}).catch(() =>`. */
const OPENS_AGAIN = /(?:[{([]|=>)\s*$/;

/** In these files a word without quotes is a name or a call, not a text. */
const CODE =
  /\.(?:[cm]?[jt]sx?|pyi?|go|rs|java|kts?|cs|rb|php|swift|cc?|cpp|hh?|hpp|mm?|scala|dart|vue|svelte|astro|lua|exs?|erl|clj|sql|tf|hcl|bicep|gradle|groovy|psm?1|r|jl|p[lm]|zig|sol|prisma|graphql)$/i;

/** A value that stands for another one: a variable, a template, a path, an address, a pattern. */
const REFERENCE =
  /\$\{|\$\(|\{\{|#\{|<[^>]*>|\{\w[\w.]*\}|^[a-z][a-z0-9+.-]{1,20}:\/\/|^(?:op|vault|env|file|ssm|arn):|process\.env|environ|getenv|import\.meta|secrets?\.|^(?:\.{1,2}|~)?\/[\w.-]+(?:\/[\w.-]+)*$|\(\?|\\[bdsuwx.]|^\/[a-z]{0,6}[).,;\]?]|^[a-z_]{3,}(?::[^|]*)?\|/i;
const HASHED =
  /^\$(?:[1567y]|2[abxy]?|apr1|argon2\w*|scrypt|pbkdf2\S*|P|H)\$|^(?:sha\d+|pbkdf2\w*|scram-sha-\d+|md5)[-:$]|^\{\w{3,10}\}|^\*[0-9A-F]{40}$/i;

function isReference(value) {
  if (REFERENCE.test(value) || HASHED.test(value)) return true;
  // `$dbPassword2` and `%DB_PASSWORD%` are variables, `$Kx7mQ2wR9tLpZd` is a password
  const isVariable = /^(?:\$[a-z_][\w.[\]>:-]*|%\w+%)$/i.test(value);
  return isVariable && turnsIn(value) < value.length / 3;
}

/** The kinds in the `name = value` pairs of a line. */
function kindsByName(text, file) {
  const pairs = pairsIn(text, file);
  const kinds = pairs.map((pair) => kindOfPair(pair, file));
  // The name right before a value goes first, where it tells the kind.
  const told = new Set(pairs.filter((_, i) => kinds[i]).map(({ value }) => value));
  const more = pairsSet(text, file);
  const { short, nearer } = withoutFirstChoice(text, file);
  if (short !== text) {
    kinds.push(...kindsByShape(short));
    for (const pair of pairsIn(short, file)) more.push(pair);
  }
  for (const pair of nearer) {
    kinds.push(...kindsByShape(pair.whole));
    more.push(pair);
  }
  for (const pair of more) {
    if (!told.has(pair.value)) kinds.push(kindOfPair(pair, file));
  }
  return kinds.filter(Boolean);
}

/** Each name of a key that is set on the line, with every text in what it is set to. */
function pairsSet(text, file) {
  const pairs = [];
  const sets = [...matchesOf(text, KEY_IS_SET)];
  for (const [i, { 0: name, index }] of sets.entries()) {
    const inFront = text.slice(Math.max(0, index - IN_FRONT), index);
    const whole = /[?&]?[\w.-]*$/.exec(inFront)[0] + name;
    if (NOT_THE_KEY.test(whole) || ABOUT_THE_KEY.test(name)) continue;
    const end = index + name.length;
    // What stands behind the next such name belongs to that one.
    const right = text.slice(end, Math.min(end + 700, sets[i + 1]?.index ?? text.length));
    for (const value of keysIn(right, whole, file)) {
      const pair = pairsIn(`${inFront}${name}"${value}"`, file).at(-1);
      if (pair?.value === value) pairs.push(pair);
    }
  }
  return pairs;
}

/** In the address of a page, or a yes or no: `?api_key=`, `hasApiKey`. */
const NOT_THE_KEY = /^[?&]|^(?:is|has|can|should|show)(?=[A-Z_])/;
/** What there is to say of a key: `API_KEY_HEADER`. */
const ABOUT_THE_KEY =
  /_(?:fields?|headers?|names?|labels?|paths?|files?|tables?|columns?|events?|scopes?|urls?|version|regex|pattern|expir\w*|created|owners?|users?|clients|errors?|icons?|images?|colors?)\b/i;

/** The texts, and the long number, that a name gets. */
function keysIn(right, name, file) {
  const number = /^\s*(0x[0-9a-f]{64})n?(?!\w)/i.exec(right)?.[1];
  if (number) return [number];
  // In a notebook the code is a text itself.
  const code = /^[^"'`]*\\["']/.test(right) ? unescaped(right) : right;
  return textsIn(code, CODE.test(file))
    .filter(({ choice, value }) => {
      return SECRET_NAME.test(name) || !isPublicChoice(choice, value.startsWith("AIza"));
    })
    .map(({ value }) => value);
}

const CAN_BE_KEY = /^[!-~]{8,}$/;
const canBeKey = (value) =>
  CAN_BE_KEY.test(value) && !NO_KEY.test(value) && !PUBLIC_KEY_BYTES.test(bytesOf(value));
const DEPTH = { "(": 1, "[": 1, "{": 1, ")": -1, "]": -1, "}": -1 };

/** The texts in what a name is set to, each with all that stands in front of it. */
function textsIn(right, isCode) {
  const texts = [];
  const isShell = !isCode && /^\S/.test(right); // `NAME=value` ends at a space
  const ends = isShell ? /^[\s,]$/ : /^,$/;
  const open = [];
  for (const { 0: part, 2: value = "", index } of right.matchAll(PART)) {
    const before = right.slice(Math.max(0, index - 60), index);
    if (!keepOpen(open, part, before) || open.length > MOST_OPEN) break;
    if (part === ";" || (open.length === 0 && ends.test(part))) break;
    const choice = right.slice(0, index);
    if (!canBeKey(value) || isLabel(value, choice, right.slice(index + part.length))) continue;
    if (isGiven({ before, choice, open, value })) texts.push({ choice, value });
  }
  return texts;
}

/** Whether a short text is a name in a map: `"acme-4o": env.ACME`. */
const isLabel = (value, choice, behind) =>
  value.length < 16 && /^\s{0,9}(?:=>|->|:(?!:))/.test(behind) && !choice.includes("?");

/** Keeps what stands in front of each open bracket. Says no to a bracket that closes one from further up. */
function keepOpen(open, part, before) {
  if (DEPTH[part] === 1) open.push(before + part);
  return DEPTH[part] !== -1 || open.pop() !== undefined;
}

/**
 * What is no key by its looks: a name (`OpenAI:ApiKey`), a file, a time and its format, a method, a set of
 * signs, a path, a filter, a model, `client_id=...`.
 */
const NO_KEY = new RegExp(
  [
    "(?:api|auth|access|refresh|client|app|secret|private|encryption|signing)[-_.:]?(?:key|token|secret)s?" +
      "(?:[-_.]?[a-z]{2,12}){0,3}(?:[-_.]?v?\\d{1,2}(?:[-_.]?[a-z]{2,12}){0,3})?$",
    "\\.(?:pem|p8|p12|pfx|key|der|json|ya?ml|txt|crt|cer|svg|png|jpe?g)$",
    "^\\d{4}-\\d\\d-\\d\\dT[\\d:.]+(?:Z|[+-]\\d\\d:?\\d\\d)?$",
    "^(?:prime\\d+v\\d|secp\\d+[kr]\\d|brainpoolP\\d+[rt]\\d|PBKDF2\\w*|(?:Hmac)?SHA-?\\d+|aes-?\\d+-\\w+)$",
    "\\.ssh/|(?:^|/)id_(?:rsa|dsa|ecdsa|ed25519)\\b|^v\\d+/[a-z]|^\\.[\\w.]*\\[\\d*\\]",
    "^(?:%-?\\d{0,3}[a-z][-_:./T]?){3,}$|a-z.{0,4}0-9|^#[a-z_-]{3,}|^(?:gpt|claude|gemini|llama|mistral)-",
    "^[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){3,}(?:/\\d+)?$",
    "^[?&]?[a-z][a-z_]{1,20}=[^=]|\\.apps\\.googleusercontent\\.com$",
  ].join("|"),
  "i",
);

/**
 * A text that is compared (`x === "..."`, `x.startsWith("...")`), an index (`env["..."]`) or looked up (`settings.Get("...")`), and what
 * is no text at all, because a quote before it closes one: `"a"b"..."`.
 */
const NOT_GIVEN = new RegExp(
  [
    "[=!<>]=\\s*$",
    "(?:starts?_?with|ends?_?with|has_?(?:prefix|suffix)|contains|includes?|equals\\w*|matches)\\??\\([^()]*$",
    "\\bin\\s*[([][^()[\\]]*$",
    "[\\w)\\]](?:\\?\\.?|(?<!\\bvec)!)?\\[\\s*$",
    "(?:^|[^a-z])(?:get(?!_?(?:or|bytes))|env|read(?!\\w*key)|find|fetch|look_?up|has(?!h)|config|settings?|" +
      "require(?!_?non)|import(?!\\w*key)|(?<!_)t(?=!?\\())\\w*!?(?:<[^<>()]{1,40}>)?\\(\\s*$",
    "(?:find|where)\\w*\\([^()]*$",
    "[\"'`]\\w+$",
  ].join("|"),
  "i",
);
/** Where the name of a variable belongs, and some write the key itself: `getenv("...")`. */
const VARIABLE = /env(?:iron)?(?:\.(?:get|fetch))?[([]\s*$/i;
const NO_VARIABLE = /^(?=.*\d)(?=.*[a-z])[A-Za-z0-9]{24,}$/;

/** The id of something: a UUID, one of MongoDB, a commit, a ULID, `price_...`. */
const ID =
  /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{24}|[0-9a-f]{40}|c[a-z0-9]{24}|01[0-9A-HJKMNP-TV-Z]{24}|(?:price|prod|cus|user|acct|pi|sub|we|org|team|asst|evt|file|thread|run|msg)_\w{14,})$/i;
/** Brackets, and calls that only wrap a text or name a default: `("`, `new Key("`, `str("`, `.default("`. */
const WRAPS =
  /(?:^|[^\w.\s])\s*\($|\bnew\s[\w.:]*(?<!id)\($|(?<![a-z])(?:str|string|secretstr|key|secret|uuid|from|parse|default|(?:get_?)?or(?:_?else)?)\($/i;

/** The name of an argument, of a field or of an option right before a text: `id: "..."`, `--id "..."`. */
const NAMED_TEXT = /(?:(["'`]?)([\w-]+)\1\s{0,40}(?:=>|[:=])|\s--?([\w-]{2,}))\s*$/;
const IS_DEFAULT =
  /^(?:\w+_)?(?:default|value|fallback|key)$|^(?:default|def|fallback|secret)_?(?:value|val|var|to)$|^(?:initial|missing|raw|data|hex(?:str)?|base64Encoded)$/i;
const IS_STAGE =
  /^(?:prod(?:uction)?|dev(?:elopment)?|stag(?:e|ing)|test(?:ing)?|live|local|debug|release|sandbox|ios|android|web|mac(?:os)?|windows|linux|native)$/i;
/** What there is to say of a key, or of the one that a token is for, in any capitals and at the end of a name. */
const IS_ABOUT =
  /^(?:id|hash|sha\d*|\w*sum|digest|fingerprint|thumbprint|version|commit|revision|ref|build|image|icon|tag|type|class(?:Name)?|curve|algorithm|name|label|title|email|user|owner|org|project|tenant|team|workspace|session|family|slug|region|zone|model|agent|address|etag|pk|prefix|header|scheme|scopes?|url|created|expires|used|updated|date|time|start|code|kid|kty|crv|iv|salt|nonce|x|y|n|x5[tc]|pub(?:lic)?|ciphertext|sub(?:ject)?|iss(?:uer)?|aud(?:ience)?|azp|jti|[suc]id|ips?)$/i;
const ENDS_ABOUT =
  /[a-z\d](?:I[dDpP]s?|Hash|Sum|Version|At|Name|By|On|Date|Time|Url|URL|Prefix)$|[_-](?:ids?|ips?|hash|sum|version|at|name|by|on|date|time|url|prefix)$/;
/** A map from the start: `{ acme: "..." }`, `['acme' => "..."]`, `dict(acme="...")`. */
const MAP = /^[\s(]*(?:(?:Object\.freeze|array|dict)\s?\(\s*)?[{[]?[^()]*$/;
/** A default in such a map: `{ acme: getenv("ACME", "...") }`. */
const LOOKED_UP = new RegExp(`[\\w.]{0,40}(?:${ELSE})\\s*$`, "i");

/** Whether the text stands in such a map, whatever closed brackets there are before it. */
function isInMap(choice) {
  const texts = choice.replace(LOOKED_UP, "").replace(TEXTS, '""');
  return MAP.test(texts.replace(/\([^()]*\)/g, "").replace(/\([^()]*\)/g, ""));
}

/** Whether a text is what the name gets, and not that of another name (`id: "..."`). */
function isGiven({ before, choice, open, value }) {
  if (NOT_GIVEN.test(before)) return VARIABLE.test(before) && NO_VARIABLE.test(value);
  const name = nameOf(before, open, choice.includes("?"));
  // `<Row accessToken={token} value="..." />`: outside of brackets a name starts something new.
  const isSure = open.length > 0 && (IS_DEFAULT.test(name) || IS_STAGE.test(name));
  if (ID.test(value)) return isSure || (!name && (open.length === 0 || WRAPS.test(open.at(-1))));
  if (isSure || !name) return true;
  if (IS_ABOUT.test(name) || ENDS_ABOUT.test(name)) return false;
  return open.length > 0 && isInMap(choice);
}

/** The start of a list or of a call: `[`, `new Id(`, `[]string{`, `new List<string> {`. */
const LIST_OR_CALL =
  /(?:new\s{0,9})?(?:[\w.]*[([]|(?:\[\w*\]|[\w.]{1,40}<[^<>]{1,40}>)[\w.*]{0,40}\s{0,9}(?:\(\)\s{0,9})?\{)$/;

/** The name that a text belongs to, also through a list or a call: `in: ["..."]`, `sub: new Id("...")`. */
function nameOf(before, open, isEither) {
  for (const text of [before, ...open.toReversed()]) {
    const inFront = text.replace(LIST_OR_CALL, "");
    if (isEither && /\s:\s*$/.test(inFront)) return ""; // `a ? b : "..."`
    const [, , field, option] = NAMED_TEXT.exec(inFront) ?? [];
    if (field ?? option) return field ?? option;
    if (text.endsWith("{")) return "";
  }
  return "";
}

/** The name of a key, and with what follows it: `SITE_KEY` and `SITE_KEY_V3`. */
const ANY_KEY = /([\w.-]{0,60}(?:key|token|secret))\w{0,20}/gi;

/** ` : "..."` and `or "..."` at the end of a match, with or without a bracket. */
const ENDS_IN_COLON = /\s:\s*(?:\w*\(\s?)?$/;
const ENDS_IN_WORD = /\b(?:or|else)\s*(?:\w*\(\s?)?$/i;
const TEXT_FILE = /\.(?:mdx?|markdown|rst|adoc|txt)$/i;
/** `env.GEMINI`, `ENV["GEMINI"]`, `getenv("GEMINI")` at the start of what goes first. */
const STARTS_AS_CODE = /^[\s(!]*(?!e\.g|i\.e)[\w$]+(?:\??\.\w|\[|\(|::|->)/;
const COMMENT = /(?:^|\s)(?:\/\/|\/?\*|#|--|<!--)/;

/**
 * Whether the text only looks like a fallback: the colon is that of a map, `["id" : "..."]`, and not that of
 * `a ? b : "..."`, or the word is that of a sentence, `token: the id or "..."`.
 */
function isNoFallback(all, name, inFront, file) {
  if (ENDS_IN_COLON.test(all)) return !all.includes("?");
  // `"name": x or "..."` and `name: {{ x or "..." }}` are no sentences.
  if (!/[^"']\s*:\s*$/.test(name) || !ENDS_IN_WORD.test(all) || all.includes("{{")) return false;
  if (STARTS_AS_CODE.test(all.slice(name.length))) return false;
  return TEXT_FILE.test(file) || COMMENT.test(inFront);
}

/** Whether all the names of keys in what goes first are public. For Google's keys the last one decides. */
function isPublicChoice(choice, isGoogle) {
  const names = [...choice.matchAll(ANY_KEY)];
  if (names.length === 0) return false;
  if (!isGoogle) {
    return names.every(([whole, first]) => isPublicName(first) && !SECRET_NAME.test(whole));
  }
  const said = names.map(([whole]) => isPublicGoogleName(whole));
  return said.at(-1) === true && !said.includes(false);
}

/**
 * `API_KEY = env.GEMINI || "..."` as `API_KEY = "..."`, unless what goes first is public. The names in there
 * stand nearer to the text and get it too, as a pair each: `token = login(password: env.ADMIN || "...")`.
 */
function withoutFirstChoice(text, file) {
  const nearer = [];
  let short = "";
  let done = 0;
  let last = 0;
  FALLBACK.lastIndex = 0;
  for (let match = FALLBACK.exec(text); match; match = FALLBACK.exec(text)) {
    const { 0: all, 1: name, index } = match;
    const end = index + all.length;
    FALLBACK.lastIndex = index + name.length;
    if (index < last) {
      const inFront = text.slice(Math.max(0, index - IN_FRONT), index);
      if (isPassed(all.slice(name.length), name, inFront) || !isFallbackOf(match, file)) continue;
      const pair = pairAt(inFront.length, inFront + name + text.slice(end, end + 700), file);
      if (pair) nearer.push(pair);
      continue;
    }
    last = end;
    if (!isFallbackOf(match, file)) continue;
    short += text.slice(done, index) + name;
    done = end;
  }
  return { short: short + text.slice(done), nearer };
}

/**
 * Whether a name has its value before the text comes: its bracket is closed, as in `build({ token: t }) || "..."`,
 * or its colon is that of `a ? b.token : "..."`.
 */
function isPassed(choice, name, inFront) {
  if (/:\s*$/.test(name) && /\?\s*[\w.$@]*$/.test(inFront)) return true;
  let open = 0;
  for (const [part] of choice.replace(TEXTS, "").matchAll(/[()[\]{}]/g)) {
    open += DEPTH[part];
    if (open < 0) return true;
  }
  return false;
}

/** Whether a name gets the text behind such a match. */
function isFallbackOf({ 0: all, 1: name, index, input }, file) {
  const inFront = input.slice(Math.max(0, index - 200), index);
  if (isNoFallback(all, name, inFront, file)) return false;
  const end = index + all.length;
  const isGoogle = input.slice(end, end + 40).includes("AIza");
  const start = /[\w.-]{0,60}$/.exec(inFront)[0];
  return SECRET_NAME.test(start + name) || !isPublicChoice(all.slice(name.length), isGoogle);
}

/** Each name with a value behind it, and what there is to know about the two. */
function pairsIn(text, file) {
  const pairs = [];
  for (const match of matchesOf(text, NAMED)) {
    const value = valueIn(match);
    if (CAN_BE_KEY.test(value)) pairs.push(describePair(match, value, file));
  }
  return pairs;
}

/** The name that stands at an index, with its value. */
function pairAt(index, text, file) {
  NAMED_HERE.lastIndex = index;
  const match = NAMED_HERE.exec(text);
  const value = match ? valueIn(match) : "";
  return CAN_BE_KEY.test(value) ? describePair(match, value, file) : undefined;
}

function kindOfPair(pair, file) {
  if (!isAssigned(pair)) return undefined;
  const { value, whole } = pair;
  const kind = pair.isPassword ? passwordKind(pair, file) : keyKind(pair, file);
  if (!kind || isReference(value)) return undefined;
  // A key with a shape has been named already.
  return kindsByShape(whole).length === 0 ? kind : undefined;
}

function valueIn(match) {
  const [text, , , , , quote, quoted, bare] = match;
  if (quote) return quoted.replace(/\\+$/, "").trim();
  if (text.endsWith(":-")) return bare.split("}", 1)[0];
  let value = bare.replace(/[,;]+$/, "");
  // `(name: value)` and `${NAME:value}`: a bracket that it does not open is no part of it.
  if (!/[([{]/.test(value)) value = value.replace(/[)\]}]+[.,;]*$/, "");
  // Without quotes `;`, `&` and `,` end a value in an address or a connection string. Where the
  // value ends the line and no other name follows, they are part of it.
  const end = match.index + text.length + bare.length;
  const endsTheLine = /^\s*(?:#|$)/.test(match.input.slice(end, end + 40));
  if (endsTheLine && !/[,;&][\w. ]*=|[;&]{2}|&\w+;/.test(value)) return value;
  return value.split(/;|&(?=[\w.%-]+=|&|\w+;|$)|,(?=\w+=)/, 1)[0];
}

/** How much of the line in front of a name is looked at. */
const IN_FRONT = 90;

/** What there is to know about a name and its value. */
function describePair(match, value, file) {
  const { index, input } = match;
  const [text, password, key, loose, space, quote] = match;
  const said = password ?? key ?? loose;
  const before = /[\w.-]*$/.exec(input.slice(Math.max(0, index - 60), index))[0];
  const start = index - before.length;
  const name = before + said;
  const isCode = CODE.test(file);
  const isGlued = /\w\??=$/.test(text);
  return {
    name,
    /** What follows the name: `_MAPS` in `API_KEY_MAPS`. */
    after: /^\w*/.exec(text.slice(said.length))[0],
    value,
    before,
    quote,
    isCode,
    isGlued,
    isPassword: password !== undefined,
    isLoose: loose !== undefined,
    isKey: /key$/i.test(said),
    /** A name that leaves no doubt, so a value counts that would be too short or too plain elsewhere. */
    isClear: /(?:api|private)[-_.]?key$/i.test(said),
    /** A name in capitals, in code only where it is set as in a shell: `NAME=value`. */
    isSetting: /^[A-Z][A-Z0-9_]*$/.test(name) && (isGlued || !isCode),
    /** What stands between the two, or nothing but a space. */
    separator: space === undefined ? text.slice(said.length).trim() : " ",
    inFront: input.slice(Math.max(0, start - IN_FRONT), start),
    startOfLine: input.slice(0, 40).trimStart(),
    isFirst: start < 80 && /^[\s-]*$/.test(input.slice(0, start)),
    isYaml: /\.ya?ml$/i.test(file),
    /** The name with its value, and the signs behind it, which can belong to a key with a shape. */
    whole: input.slice(start, index + text.length + value.length + 40),
  };
}

/** Whether the name gets the value here, or only stands beside it. */
function isAssigned(pair) {
  const { name, before, quote, separator, startOfLine } = pair;
  if (separator === " ") {
    // `--password value`, `ENV NAME value` and `PASSWORD 'value'`, but not "Pass `value`"
    if (before.startsWith("-") || startOfLine.startsWith("ENV ")) return true;
    return quote !== undefined && name.length > "pass".length;
  }
  // `setPassword("value")` and `.password("value")`, but not `validatePassword("value")`
  if (separator.endsWith("(")) return quote !== undefined && /(?:set|with|\.)$/i.test(before);
  if (quote) return true;
  if (separator.endsWith("|")) return startOfLine.startsWith("|"); // a row of a table, or a pipe
  return isPlainText(pair);
}

/** Whether a value without quotes is a text, and no name, call or tag. */
function isPlainText({ value, separator, isCode, isGlued, isSetting, inFront, isYaml }) {
  if (isYaml && /^[!&*][A-Za-z_][\w.-]*$/.test(value)) return false;
  // `NAME=value` in a script, and inside a text `?name=value`, `;name=value` or `user=x name=value`
  if (isGlued && (isSetting || /(?:[?&;:"'`]|\w=[^\s=(),{}]{1,80}\s)$/.test(inFront))) {
    return !(isCode && /^[\w$.]+\(/.test(value));
  }
  // In code a whole header can stand in quotes: `"X-Api-Key: value"`
  const isText = !isCode || (separator === ":" && /["'`]$/.test(inFront));
  return isText && !/[()[\]{}]/.test(value);
}

/** Names of keys that a web page may show, unless the name says otherwise. */
const PUBLIC_NAME =
  /(?<!re)public|pub[-_.]?key|publishable|(?<!c)anon(?!ym)|(?:site|page|cursor|sync|continuation|cancel|[cx]srf|authenticity|cache|storage|idempotency|partition|sort)[-_.]?(?:token|key)$/i;
const SECRET_NAME = /secret|private|pass/i;
const isPublicName = (name) => PUBLIC_NAME.test(name) && !SECRET_NAME.test(name);
/**
 * Publishable keys of Stripe, Mapbox, PostHog and Supabase, the key of Azure's emulator, and the address
 * of a contract.
 */
const PUBLIC_VALUE =
  /^(?:pk(?:_live_|_test_|\.)|phc_|sb_publishable_|NRJS-|ssh-|Eby8vdM02x|0x[0-9a-f]{40}$)/i;

function keyKind(pair, file) {
  const { value, isKey, isClear } = pair;
  if (LOCK_FILE.test(file)) return undefined; // full of checksums
  if (pair.isLoose && !canBeLoose(pair)) return undefined;
  const isRandom =
    (value.length >= 16 && isRandomKey(value)) ||
    (isClear && (isShortKey(value) || isPlainKey(value)));
  if (!isRandom || isStandIn(value) || isPublicKey(pair)) return undefined;
  return isKey ? "key" : "token or secret";
}

/**
 * A name that ends in `secret`, `token` or `key` counts as a setting in capitals. In quotes or at
 * the start of a line it needs a long value, and a key one without the `:` and `.` of a path. A plain
 * `key: "..."` is mostly the key of a list, so it has to be a constant of hex digits. 40 of those are
 * a commit.
 */
function canBeLoose({ name, value, quote, isKey, isCode, isSetting, isFirst, separator }) {
  if (isSetting) return true;
  if ((!quote && !isFirst) || value.length < 20 || !hasDigit(value)) return false;
  if (!isKey) return true;
  if (!/^[\w+/=-]{32,}$/.test(value) || value.length === 40) return false;
  if (name.toLowerCase() !== "key") return true;
  return isCode && separator.endsWith("=") && /^[0-9a-f]+$/i.test(value);
}

function isPublicKey(pair) {
  const { name, value } = pair;
  if (PUBLIC_VALUE.test(value)) return true;
  if (value.startsWith("AIza")) return isPublicGoogleKey(pair);
  const { role, iss } = claimsOf(value.split(".")[1]);
  if (role === "anon" || iss === "supabase-demo") return true;
  // 64 bytes in Base64 are no label: Azure's command line reads the key of an account from AZURE_STORAGE_KEY.
  if (/storage[-_.]?key$/i.test(name) && /^[\w+/]{86}==(?![\w+/=])/.test(value)) return false;
  return isPublicName(name);
}

/**
 * Google's older keys all look alike, and those for maps and Firebase stand in every web page that uses
 * them. So the key's own name decides, and where that says nothing, the one that gets the value does:
 * `API_KEY` in `API_KEY = config.key || "..."`. In doubt a key counts.
 */
function isPublicGoogleKey(pair) {
  const { name, after, value, quote, isGlued, inFront } = pair;
  const [outer, further] = namesInFront(pair);
  const isPublic = isPublicGoogleName(name + after) ?? isPublicGoogleName(outer);
  if (isPublic !== undefined) return isPublic;
  if (!/^AIza[\w-]{35}/.test(value)) return true; // made up: a real one has 39 characters
  if (isPublicGoogleName(further) === false) return false;
  if (/^(?:data-[a-z-]*)?api-key$/i.test(name) && isGlued && quote) return true; // `<google-map api-key="...">`
  if (/api[-_.]key/i.test(`${name} ${outer} ${further}`)) return false;
  // `apiKey` is what Firebase calls its own, and what the library of Gemini wants too: `new GoogleGenAI({`
  return !/(?:genai|generative(?:ai|model))\w*(?:\.\w+)*[({]/i.test(inFront);
}

/**
 * `API_KEY` in front of a value that is surely its own: `API_KEY=...` up to a space, `API_KEY = ...`, and
 * `API_KEY: ...` at the start of a line. A second colon can be that of another name or of `a ? b : c`.
 */
const GETS_THE_VALUE =
  /(?<=^\s*["']?)[\w.-]*api_?key\w*(?=["']?\s*:[^:=;]*$)|[\w.-]*api_?key\w*(?=(?:=[^\s:=;,]*|(?::\s?\w+)?\s+(?::|\|\||\?{1,2})?=[^:=;]*)$)/i;
const MAY_GET_THE_VALUE = /[\w.-]*api_?key\w*(?=\s*(?:\|\||\?{1,2})?=[^=;]*$)/i;

/**
 * The name that gets a fallback, and one that may get it, as in `API_KEY = a ? b : c.key || "..."`. The
 * second can make a key count, but not let it pass, so a public one is left out.
 */
function namesInFront({ separator, inFront }) {
  if (!/(?:\|\||\?\?|,|:-)$/.test(separator)) return ["", ""];
  const start = inFront.length < IN_FRONT ? inFront : `...${inFront}`; // cut off, so no start of a line
  const outer = GETS_THE_VALUE.exec(start)?.[0] ?? "";
  const further = MAY_GET_THE_VALUE.exec(inFront)?.[0] ?? "";
  return [outer, isPublicGoogleName(further) ? "" : further];
}

const MAPS = /(?<![a-z])g?maps?(?![a-z])|(?<![A-Z])G?MAPS?(?![A-Z])|Maps?(?![a-z])/;

/** Whether a name tells one of Google's public keys from a secret one, and which it is. */
function isPublicGoogleName(name) {
  if (/gemini|genai/i.test(name)) return false;
  if (isPublicName(name)) return true;
  if (/google|server|secret/i.test(name)) return false;
  return /firebase/i.test(name) || MAPS.test(name) ? true : undefined;
}

/** How often a text goes from letters to digits or back, or from a small letter to a capital. */
function turnsIn(value) {
  return value.match(/(?<=[A-Za-z])(?=\d)|(?<=\d)(?=[A-Za-z])|(?<=[a-z])(?=[A-Z])/g)?.length ?? 0;
}

/** Random text turns every few characters, words do not. */
function isRandomKey(value) {
  if (turnsIn(value) >= Math.max(3, value.length / (hasDigit(value) ? 8 : 5))) return true;
  return value.length >= 40 && isRandomPassword(value); // with many signs, like the key of Django
}

/** Of 10 to 15 characters: `a7Kq2xR9mB`, but not `version2` or `Harbour2025`. */
function isShortKey(value) {
  if (value.length < 10 || value.length > 15 || isStockPassword(value)) return false;
  const turnsOften = /^[a-z0-9]+$/i.test(value) && turnsIn(value) >= Math.max(3, value.length / 4);
  return turnsOften || isRandomPassword(value);
}

/** Only digits, or only letters that make no words: few vowels, and four others in a row. */
function isPlainKey(value) {
  if (/^\d{16,}$/.test(value)) return true;
  if (!/^[a-z]{20,}$/i.test(value)) return false;
  // `probablySupportsContext` has a capital now and then, a random key has one every few letters.
  const isMixed = /[a-z]/.test(value) && /[A-Z]/.test(value);
  if (isMixed && turnsIn(value) < value.length / 8) return false;
  const vowels = value.match(/[aeiou]/gi)?.length ?? 0;
  return vowels < value.length * 0.3 && /[^aeiouy]{4}/i.test(value);
}

const HEADER = /\b(?:Bearer|Basic)\s{1,4}([\w+/=.~-]{20,600})/g;

function hasTokenInHeader(text, file) {
  for (const [, value] of matchesOf(text, HEADER)) {
    if (kindsByShape(value).length > 0) continue;
    // `Basic` has a name and a password in Base64. Either can be the key of a service.
    const login = /^([ -9;-~]*):([ -~]*)$/.exec(Buffer.from(value, "base64").toString("latin1"));
    const isSecret = (part) =>
      isPassword(part.replaceAll(" ", ""), file) ||
      kindsByShape(part).length > 0 ||
      (part.length > 128 && isRandomKey(part)); // too long for a password
    const isKey = login
      ? login.slice(1).some(isSecret)
      : !isStandIn(value) &&
        isRandomKey(value) &&
        !isPublicKey({ name: "", after: "", separator: "", inFront: "", value });
    if (isKey) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Passwords
// ---------------------------------------------------------------------------------------------

const LOCK_FILE =
  /[.-]lock(?:b|file)?(?:\.(?:json|ya?ml|hcl))?$|(?:^|\/)(?:npm-shrinkwrap\.json|go\.sum)$/i;
/** Files whose passwords are made up for show: tests, samples, pages and translations. */
const FOR_SHOW = [
  /(?:^|[/_.-])(?:tests?|specs?|e2e|cypress|playwright|fixtures?|testing|mocks?|seeds?|seeders?|factories|stubs?|stories|examples?|samples?)(?:[/_.-]|$)/i,
  /(?:Test|Tests|Spec|Seeder|Factory)\.\w+$/,
  /\.(?:mdx?|rst|adoc)$|(?:^|\/)(?:docs?\/|README)/i,
  /(?:^|\/)(?:locales?|i18n|l10n|lang|translations?)\/|(?:^|\/)messages\/[\w-]+\.json$|\.(?:arb|po)$/,
];

/** Words that stand in most made-up passwords, and in every stock one. */
const STOCK_WORDS =
  /pass(?:word|wd|phrase|code)?|secret|test(?:ing|er)?|admin(?:istrator)?|root|user(?:name)?|guest|postgres(?:ql)?|mysql|mariadb|mongo|redis|rabbitmq|minio|foo|bar|hello|world|default|supabase|local|letmein|welcome|string|hash(?:ed)?|super|strong|secure|wrong|correct|invalid|valid|new|old|long|very|some|dummy|demo|dev|change|your|example|sample|placeholder|fake|mock|here|my|the|this|required|min|max|qwerty/gi;
const LOOK_ALIKE = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", "@": "a", $: "s" };
/** A selector, a list of rules, words with a version, or a key with dots like `form.password.min8`. */
const NOT_A_PASSWORD =
  /^[#.][a-z_][\w-]*$|^\[|\[\w[\w-]*[=\]]|\||^[a-z]+(?:[._:-][a-z]+)*(?:[._:-]?v?\d{1,2})?$|^[a-z][a-z0-9]*(?:[.:/][a-z0-9_-]+){2,}$/;

/**
 * Whether a value is a password. One that looks random counts in every file. One that a person made
 * up counts only in the project's own files, because tests and pages are full of those.
 */
function isPassword(value, file, canBeMadeUp = true) {
  if (!/^[!-~]{8,128}$/.test(value) || LOCK_FILE.test(file)) return false;
  if (isRandomPassword(value)) return true;
  return canBeMadeUp && !FOR_SHOW.some((some) => some.test(file)) && isMadeUpPassword(value);
}

function passwordKind({ value, separator, inFront }, file) {
  // `["password", "value"]` is a list, `("password", "value")` gives a password
  const isInList = separator.endsWith(",") && !/\(\s?["'`]$/.test(inFront);
  return isPassword(value, file, !isInList) ? "password" : undefined;
}

/** It changes between capitals, small letters, digits and signs all the time, and not as `P@ssw0rd`. */
function isRandomPassword(value) {
  let changes = 0;
  for (let i = 1; i < value.length; i++) {
    if (sortOf(value[i]) !== sortOf(value[i - 1])) changes++;
  }
  const isMixed = value.length >= 10 && hasDigit(value) && /[a-z]/i.test(value);
  // Without capitals and signs even a random value has fewer changes.
  const share = /^[a-z0-9]{16,}$/.test(value) ? 0.25 : 0.4;
  const isRandom =
    (isMixed && changes >= Math.max(5, value.length * share)) ||
    (value.length >= 12 && changes >= value.length * 0.5);
  return isRandom && !isStockPassword(value);
}

function sortOf(character) {
  if (character >= "a" && character <= "z") return "small";
  if (character >= "A" && character <= "Z") return "capital";
  return character >= "0" && character <= "9" ? "digit" : "sign";
}

function lettersLeft(value) {
  return value.replace(STOCK_WORDS, "").replace(/[^a-z]/gi, "").length;
}

function isStockPassword(value) {
  const plain = value.replace(/[013450@$]/g, (character) => LOOK_ALIKE[character]);
  return lettersLeft(plain) < 4 && plain.replace(STOCK_WORDS, "").length <= value.length - 4;
}

/** Letters and digits, with a word of its own or a sign: `Harbour2025`, `Welcome2025!`. */
function isMadeUpPassword(value) {
  if (!hasDigit(value) || !/[a-z]/i.test(value) || isMonotonous(value)) return false;
  if (NOT_A_PASSWORD.test(value)) return false;
  return lettersLeft(value) >= 4 || /[^\w-]/.test(value);
}

/** Commands that take a password without a name for it. */
const COMMANDS = [
  /\bcurl\s.{0,400}?(?<=\s)(?:-u\s?|--user[\s=])["']?[^\s:"'$]{1,60}:([^\s"']{1,200})/g,
  /\bsshpass\s{1,4}-p\s{0,4}["']?([^\s"']{1,200})/g,
  /\b(?:mysql|mariadb)[a-z-]{0,12}\s.{0,400}?(?<=\s)-p["']?([^\s"']{1,200})/g,
  /\bIDENTIFIED\s{1,4}(?:WITH\s{1,4}\S{1,60}\s{1,4})?BY\s{1,4}["']([^"']{1,200})/gi,
  /(?<=\w:)([^\s"'`/]{1,200})@(?:tcp|unix)\(/g, // the address of MySQL in Go
];

function hasPasswordInCommand(text, file) {
  return COMMANDS.some((command) => {
    for (const [, value] of matchesOf(text, command)) {
      const isNew = !isReference(value) && kindsByShape(value).length === 0;
      if (isNew && isPassword(value, file)) return true;
    }
    return false;
  });
}

/** An address with a login in it. Groups: scheme, password, host. */
const URL_LOGIN =
  /\b([a-z][a-z0-9+]{2,24}):\/\/[^\s:/@"'`<>]{0,100}:([^\s/@"'`]{3,200})@([^\s/:?"'`,;)\\]{1,200})/gi;
const DATABASE =
  /^(?:postgres|mysql|mariadb|mongodb|redis|amqp|mssql|sqlserver|clickhouse|cockroach|nats|kafka)/i;
/** A name without a dot, like `localhost` or `db`, is this machine or a neighbour in Docker. */
const LOCAL_HOST = /^(?:127\.|0\.0\.0\.0|host\.docker\.internal|[^.]+$)|\.local$/i;
const SAMPLE_HOST = /(?:^|\.)(?:example(?:\.|$)|(?:test|invalid)$)/i;

function hasPasswordInUrl(text, file) {
  if (!text.includes("://")) return false;
  for (const [, scheme, written, host] of text.matchAll(URL_LOGIN)) {
    if (SAMPLE_HOST.test(host) || REFERENCE.test(written) || /^\$|[[\]{}]/.test(written)) continue;
    const value = withoutPercents(written);
    if (isStandIn(value) || kindsByShape(value).length > 0) continue;
    if (value.length >= 8 && isRandomKey(value)) return true;
    // A default like `app:app123@localhost` stands in every setup.
    if (isPassword(value, file, DATABASE.test(scheme) && !LOCAL_HOST.test(host))) return true;
  }
  return false;
}

function withoutPercents(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// ---------------------------------------------------------------------------------------------
// One line
// ---------------------------------------------------------------------------------------------

const ESCAPE = "\u001b";
/** What a terminal takes for a color or a move, and does not show. */
const TERMINAL = new RegExp(`${ESCAPE}(?:\\[[0-?]{0,40}[ -/]{0,4}[@-~]|[()][0-9A-Z])`, "g");
/**
 * The text of a line that also holds control characters: without the colors of a log and without the
 * zero bytes of UTF-16, and with one space for the others that stand together.
 */
function readable(line) {
  if (!/[^\P{Cc}\t\r]/u.test(line)) return line;
  let text = line.replace(TERMINAL, "");
  if (/(?:[ -~]\0{1,3}){4}/.test(text)) text = text.replaceAll("\0", "");
  return text.replace(/[^\P{Cc}\t\r]+/gu, " ");
}

/**
 * The kinds of secret in one line of `file`, in the order in which they are found, each once.
 * The name of the file tells code from text and tests from the rest; the file is not opened.
 */
function kindsIn(line, file) {
  const text = readable(line);
  const kinds = new Set(kindsByShape(text));
  if (hasPasswordInUrl(text, file)) kinds.add("password in a URL");
  if (hasTokenInHeader(text, file)) kinds.add("token or secret");
  for (const kind of kindsByName(text, file)) kinds.add(kind);
  if (hasPasswordInCommand(text, file)) kinds.add("password");
  return [...kinds];
}

// ---------------------------------------------------------------------------------------------
// Git
// ---------------------------------------------------------------------------------------------
// Everything git prints is read as Latin-1, which keeps each byte: a file and its name can be in any
// encoding, and all that is looked for is ASCII.

/** What was found: the place as it is printed, and its kinds. */
const hits = new Map();
/** What could not be read, with the reason. */
const notRead = [];

function addHits(kinds, path, commit) {
  if (kinds.length === 0) return;
  // A file with such a name could pass for the result.
  const place = commit ? `${commit} ${shown(path)}` : shown(path).replace(/^RESULT:/, "./$&");
  hits.set(place, new Set([...(hits.get(place) ?? []), ...kinds]));
}

const utf8 = (bytes) => Buffer.from(bytes, "latin1").toString("utf8");

/** A name as it can be printed: nothing in it can start a new line or turn the text around. */
function shown(bytes) {
  return utf8(bytes).replace(
    /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu,
    (character) => `\\u{${character.codePointAt(0).toString(16)}}`,
  );
}

/**
 * The environment for git. A hook and a developer's shell can set variables that point git at
 * another repository or change what it prints. Only those that say where its settings are stay.
 */
const environment = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !/^GIT_/i.test(name) ||
        /^GIT_(?:CONFIG|EXEC_PATH$|CEILING_DIRECTORIES$|DISCOVERY_ACROSS_FILESYSTEM$)/i.test(name),
    ),
  ),
  LC_ALL: "C",
  // A push sends the real commits, whatever stands in for them here.
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_GRAFT_FILE: "/dev/null",
  // A partial clone would fetch what is missing. Git before 2.44 knows only the second.
  GIT_NO_LAZY_FETCH: "1",
  GIT_ALLOW_PROTOCOL: "none",
};

/**
 * A commit under way can have its files in an index of its own (`git commit -a`), and tells its hook
 * so. Only one in the folder of this repository counts, because the variable can come from another.
 */
function takeIndexOfHook(gitFolder) {
  const { GIT_INDEX_FILE } = process.env;
  const name = basename(GIT_INDEX_FILE || "index");
  // Node.js cannot hand such a path on to git, which would then read the usual index.
  if (name !== "index" && gitFolder.includes("\ufffd")) {
    throw new Error("the path of this repository is not UTF-8");
  }
  const index = join(gitFolder, name);
  if (existsSync(index)) environment.GIT_INDEX_FILE = index;
}

/** No program that watches the files, and no index written by `git diff`. */
const SETTINGS = ["core.fsmonitor=false", "diff.autoRefreshIndex=false"];

/** Runs git and gives each line that it prints to `take`. */
async function git(args, take) {
  const child = spawn("git", [...SETTINGS.flatMap((setting) => ["-c", setting]), ...args], {
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let said = "";
  child.stderr.setEncoding("latin1").on("data", (text) => {
    said += text;
  });
  const ended = new Promise((done) => {
    child.on("error", (error) => done(`git did not start (${error.code})`));
    child.on("close", (status, signal) =>
      done(status === 0 ? "" : (reasonIn(said) ?? `git ${args[0]} ended with ${status ?? signal}`)),
    );
  });
  // In Bun this fails too when git did not start, and its own reason says more.
  const cut = await eachLine(child.stdout, take).then(
    () => "",
    (error) => error.message,
  );
  const why = (await ended) || cut;
  if (why) throw new Error(why);
  noteUnread(said);
}

/**
 * Why git failed, if it is one of these. Other messages can hold a setting, an address with a login
 * or what a filter said of the file, so they are not passed on.
 */
function reasonIn(said) {
  const known =
    /^(?:fatal|error): ((?:not a git repository|detected dubious ownership|open\(|unable to read|bad object|could not fetch|index file|bad config line).*)/m;
  const reason = known.exec(said)?.[1];
  return reason && shown(reason);
}

/** Git goes on when it cannot open a file or a folder, and only says so. */
function noteUnread(said) {
  for (const line of said.split("\n")) {
    // The ignore rules of this person: without them git names more files, not fewer.
    if (/^warning: unable to access '(?:\/|[A-Za-z]:)/.test(line)) continue;
    if (/^warning: could not open directory |: Permission denied$/.test(line)) {
      notRead.push(shown(line.replace(/^warning: could not open directory /, "")));
    }
  }
}

async function gitText(args) {
  const lines = [];
  await git(args, (line) => lines.push(line));
  return lines.join("\n");
}

/** Gives each line of a stream to `take`. */
async function eachLine(stream, take) {
  let parts = []; // of a line whose end has not come yet
  for await (const chunk of stream) {
    const lines = chunk.toString("latin1").split("\n");
    parts.push(lines.shift());
    if (lines.length === 0) continue;
    take(parts.join(""));
    parts = [lines.pop()];
    for (const line of lines) take(line);
  }
  const last = parts.join("");
  if (last) take(last);
}

/** The kinds in a line. One that has a key by itself needs no name from above. */
function kindsOf({ alone, joined }, file) {
  const kinds = kindsIn(alone, file);
  if (kinds.length > 0) return kinds;
  return joined.flatMap(({ start, added }) => kindsBehind(start, added, file));
}

/** The kinds in a line that is joined with what stands above it. */
function kindsBehind({ name, text }, added, file) {
  const kinds = kindsIn(`${text} ${added}`, file);
  if (kinds.length === 0 || kindsIn(text, file).length === 0) return kinds;
  // What the lines above hold themselves counts there, and hides nothing in this line.
  const above = name + text.slice(name.length).replace(TEXTS, '""');
  const known = kindsIn(above, file);
  return kindsIn(`${above} ${added}`, file).filter((kind) => !known.includes(kind));
}

/**
 * Reads the lines of one file in order. A value can stand on the line after its name, so a line that
 * the change does not add is read too, but it cannot count.
 */
function lineReader(path, commit) {
  const file = utf8(path);
  const textsOf = joiner(file);
  return (line, isAdded = true) => {
    const texts = textsOf(readable(line));
    if (isAdded) addHits(kindsOf(texts, file), path, commit);
  };
}

/** The options that make a patch the same for every developer and every kind of file. */
const PATCH = [
  "--patch",
  // The name of a key can stand this far above the line that changes.
  "--unified=20",
  "--diff-algorithm=myers",
  "--find-renames",
  "-l1000",
  "-O/dev/null",
  "--text",
  "--no-textconv",
  "--no-ext-diff",
  "--no-color",
  // Of a submodule only its new commit, or the file that takes its place.
  "--ignore-submodules=dirty",
  "--submodule=short",
  "--dst-prefix=b/",
];

/**
 * Reads the patches that git prints: the names from the headers, the lines from the hunks.
 * `conflicts` collects the files with a conflict, `merged` those that a merge commit changes and
 * git does not show, because it does not take them for text.
 */
function patchReader({ conflicts = [], merged = [] } = {}) {
  let commit = "";
  let path = "";
  let blobs = "";
  let columns = 0; // of signs in front of each line of a hunk: one for each parent, 0 outside
  let read = () => {};
  const headers = [
    [/^commit (.+)$/, (id) => (commit = id)],
    [/^diff --(?:cc|combined) (.+)$/, (name) => (path = unquoted(name))],
    [/^index ([0-9a-f]+,[0-9a-f,]+\.\.[0-9a-f]+)/, (ids) => (blobs = ids)],
    [/^\+{3} (.+)$/, (name) => (path = unquoted(name.replace(/\t$/, "")).replace(/^b\//, ""))],
    [/^Binary files differ$/, () => merged.push({ path, blobs, commit })],
    [/^\* Unmerged path (.+)$/, (name) => conflicts.push(unquoted(name))],
    [
      /^(@{2,}) /,
      (signs) => {
        columns = signs.length - 1;
        read = lineReader(path, commit);
      },
    ],
  ];
  return (line) => {
    // Git may leave out the space of an empty line that did not change.
    if (columns > 0 && /^(?:[-+ \\]|$)/.test(line)) {
      const signs = line.slice(0, columns);
      if (!/[-\\]/.test(signs)) read(line.slice(columns), signs === "+".repeat(columns));
      return;
    }
    columns = 0;
    for (const [header, take] of headers) {
      const match = header.exec(line);
      if (match) take(match[1]);
    }
  };
}

const ESCAPED = { a: "\u0007", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r" };
/** A name out of a header, where git writes an odd one in quotes, like a text in C. */
function unquoted(name) {
  if (!name.startsWith('"')) return name;
  return name.slice(1, -1).replace(/\\([0-7]{3}|.)/g, (_, code) => {
    if (code.length === 3) return String.fromCharCode(Number.parseInt(code, 8));
    return ESCAPED[code] ?? code;
  });
}

/** Reads a file of the work tree. A folder is a checkout of its own, and no commit takes its files. */
async function readFile(path) {
  // Node.js needs the bytes for a name that is not UTF-8, and a text for a long path on Windows.
  const text = utf8(path);
  const bytes = Buffer.from(path, "latin1");
  const name = Buffer.from(text).equals(bytes) ? text : bytes;
  const read = lineReader(path);
  try {
    const stat = lstatSync(name);
    if (stat.isSymbolicLink()) read(readlinkSync(name, "latin1"));
    // Bun opens a stream only by a text, but it can open the file by the bytes of its name.
    else if (stat.isFile()) await eachLine(createReadStream("", { fd: openSync(name) }), read);
  } catch (error) {
    // A file that is gone since git named it is in no commit.
    if (error.code !== "ENOENT") notRead.push(`${shown(path)} (${error.code ?? error.message})`);
  }
}

// ---------------------------------------------------------------------------------------------
// The three modes
// ---------------------------------------------------------------------------------------------

async function scanStaged() {
  const conflicts = [];
  await git(["diff", "--cached", ...PATCH], patchReader({ conflicts }));
  if (conflicts.length > 0) {
    throw new Error(`there is a conflict in ${firstOf(conflicts.map(shown))}`);
  }
}

async function scanTree() {
  await git(["diff", "--cached", ...PATCH], patchReader());
  // In a conflict: what differs from our side. Without a version of ours, the whole file.
  await git(["diff", "--ours", ...PATCH], patchReader());
  for (const path of await conflictsWithoutOurs()) await readFile(path);
  const names = await gitText(["ls-files", "-z", "--others", "--exclude-standard"]);
  for (const path of names.split("\0")) if (path) await readFile(path);
}

async function conflictsWithoutOurs() {
  const stages = new Map();
  for (const entry of (await gitText(["ls-files", "-z", "--unmerged"])).split("\0")) {
    const [, stage, path] = /^\S+ \S+ (\d)\t([\s\S]+)$/.exec(entry) ?? [];
    if (path) stages.set(path, `${stages.get(path) ?? ""}${stage}`);
  }
  return [...stages].filter(([, found]) => !found.includes("2")).map(([path]) => path);
}

async function scanCommits() {
  const head = await gitText(["rev-parse", "--quiet", "--verify", "HEAD"]).catch(() => "");
  if (!head) throw new Error("this branch has no commit yet");
  const remotes = (await gitText(["remote"])).split("\n");
  if (!remotes.includes("origin")) throw new Error("there is no remote named origin");

  const merged = [];
  const log = ["log", "--format=commit %h", "--no-show-signature", "--encoding=UTF-8", "--root"];
  const range = ["HEAD", "--not", "--remotes=origin", "--"];
  await git([...log, "--cc", ...PATCH, ...range], patchReader({ merged }));
  for (const file of merged) await readMerged(file);
}

/** Reads the lines of a file in a merge commit that none of its parents has. */
async function readMerged({ path, blobs, commit }) {
  const [parents, result] = blobs.split("..");
  const known = new Set();
  const isThere = (id) => /[1-9a-f]/.test(id);
  for (const id of parents.split(",").filter(isThere)) {
    await git(["cat-file", "blob", id], (line) => known.add(line));
  }
  const read = lineReader(path, commit);
  if (isThere(result)) {
    await git(["cat-file", "blob", result], (line) => read(line, !known.has(line)));
  }
}

const MODES = new Map([
  ["tree", scanTree],
  ["staged", scanStaged],
  ["commits", scanCommits],
]);

async function main(args) {
  const scan = args.length === 1 && MODES.get(args[0]);
  if (!scan) throw new Error("say what to look at: tree, staged or commits");
  const where = ["--is-inside-work-tree", "--show-cdup", "--absolute-git-dir"];
  const [isInside, toRoot, ...gitFolder] = (await gitText(["rev-parse", ...where])).split("\n");
  if (isInside !== "true") {
    throw new Error("this folder is not in the work tree of a repository");
  }
  takeIndexOfHook(utf8(gitFolder.join("\n")));
  // From the root all paths are those of the repository, whatever `diff.relative` says.
  if (toRoot) process.chdir(toRoot);
  await scan();
  if (notRead.length > 0) throw new Error(`could not read ${firstOf(notRead)}`);
}

const firstOf = (names) =>
  names.length <= 10
    ? names.join(", ")
    : `${names.slice(0, 10).join(", ")} and ${names.length - 10} more`;

/** Of a long output an agent sees only a part, and the result has to be in it. */
const MOST = 8000;

function report(failure) {
  const all = [...hits].map(([place, kinds]) => `${place}  [${[...kinds].join(", ")}]`);
  let size = 0;
  const lines = all.filter((line) => {
    size += line.length + 1;
    return size <= MOST;
  });
  if (lines.length < all.length) lines.push(`... and ${all.length - lines.length} more`);
  let result = hits.size > 0 ? `${hits.size} to look at` : "clean";
  if (failure) result = `did not run, ${failure.message.split("\n", 1)[0]}`;
  // No process.exit(): it would cut off what a pipe has not taken yet.
  process.exitCode = failure ? 2 : Math.min(hits.size, 1);
  process.stdout.on("error", () => {
    process.exitCode = 2; // nobody read the result
  });
  process.stdout.write(`${[...lines, `RESULT: ${result}`].join("\n")}\n`);
}

module.exports = { kindsIn };
if (require.main === module) main(process.argv.slice(2)).then(() => report(), report);
