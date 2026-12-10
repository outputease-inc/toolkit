import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { agentTargetsFileSchema } from "../src/schema/agent-targets";

const schema = z.toJSONSchema(agentTargetsFileSchema, {
	target: "draft-2020-12",
});

const outPath = path.resolve(
	import.meta.dirname ?? ".",
	"..",
	"data",
	"agent-targets.schema.json",
);
fs.writeFileSync(outPath, `${JSON.stringify(schema, null, 2)}\n`);
