import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startStaticServer } from "../../shared/staticServer.mjs";

const rootDir = dirname(fileURLToPath(import.meta.url));

startStaticServer({
  label: "Liuli H5",
  defaultPort: 5174,
  distRoot: resolve(rootDir, "dist")
});
