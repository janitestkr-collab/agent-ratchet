import { execFile, execFileSync } from "node:child_process";

const MAX_BUFFER_BYTES = 64 * 1024 * 1024;

/**
 * Normalize a relative git path to POSIX forward slashes without quotes or leading `./`.
 * @param {string | null | undefined} pathText
 * @returns {string}
 */
export function normalizeRelPath(pathText) {
  if (!pathText) return "";
  let p = String(pathText).trim();
  if (p.startsWith('"') && p.endsWith('"') && p.length >= 2) {
    p = p.slice(1, -1);
  }
  p = p.replace(/\\/g, "/");
  if (p.startsWith("./")) {
    p = p.slice(2);
  }
  return p;
}

/**
 * Run a git command synchronously without shell interpolation.
 * @param {string} workDir
 * @param {string[]} gitArgs
 * @returns {{ exitCode: number; stdout: string; stderr: string }}
 */
export function runGit(workDir, gitArgs) {
  const args = ["-c", "core.quotepath=false", "-C", workDir, ...gitArgs];
  try {
    const stdout = execFileSync("git", args, {
      encoding: "utf8",
      maxBuffer: MAX_BUFFER_BYTES,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return { exitCode: 0, stdout, stderr: "" };
  } catch (err) {
    const e = /** @type {any} */ (err);
    const exitCode = typeof e?.status === "number" ? e.status : 1;
    const stdout = typeof e?.stdout === "string" ? e.stdout : e?.stdout?.toString("utf8") ?? "";
    const stderr =
      typeof e?.stderr === "string"
        ? e.stderr
        : e?.stderr?.toString("utf8") ?? String(e?.message ?? "git execution failed");
    return { exitCode, stdout, stderr };
  }
}

/**
 * Run a git command asynchronously without shell interpolation.
 * @param {string} workDir
 * @param {string[]} gitArgs
 * @returns {Promise<{ exitCode: number; stdout: string; stderr: string }>}
 */
export function runGitAsync(workDir, gitArgs) {
  const args = ["-c", "core.quotepath=false", "-C", workDir, ...gitArgs];
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      {
        encoding: "utf8",
        maxBuffer: MAX_BUFFER_BYTES,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ exitCode: 0, stdout: stdout ?? "", stderr: stderr ?? "" });
          return;
        }
        const e = /** @type {any} */ (err);
        const exitCode = typeof e?.code === "number" ? e.code : 1;
        resolve({
          exitCode,
          stdout: typeof stdout === "string" ? stdout : "",
          stderr: typeof stderr === "string" && stderr ? stderr : String(e?.message ?? "git failed"),
        });
      }
    );
  });
}
