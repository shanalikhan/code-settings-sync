import { readdirSync } from "fs";
import * as path from "path";

// Entry point that VS Code's extension host calls through --extensionTestsPath.
export async function run(): Promise<void> {
  const { default: Mocha } = await import("mocha");
  const mocha = new Mocha({ ui: "bdd", color: true, timeout: 5000 });
  for (const file of readdirSync(__dirname, { recursive: true }) as string[]) {
    if (file.endsWith(".test.js")) {
      mocha.addFile(path.join(__dirname, file));
    }
  }
  await new Promise<void>((resolve, reject) =>
    mocha.run(failures =>
      failures ? reject(new Error(`${failures} tests failed.`)) : resolve()
    )
  );
}
