// oxlint-disable effecttsgo/node-builtin-import -- Build the single offline file and pin its inline script by digest.
import { buildSync } from "esbuild";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

const { outputFiles } = buildSync({
  absWorkingDir: import.meta.dirname,
  entryPoints: ["reader.ts"],
  bundle: true,
  write: false,
});
const script = outputFiles[0]!.text;
const hash = NodeCrypto.createHash("sha256").update(script).digest("base64");
const template = NodeFS.readFileSync(new URL("reader.html", import.meta.url), "utf8");
NodeFS.writeFileSync(
  "thread-reader.html",
  template
    .replace("HASH", hash)
    .replace(/<script>[^<]*<\/script>/, () => `<script>${script}</script>`),
  { flag: "wx" },
);
