// Load Bun in the trusted profile, then restore the caller's checkout for the operation.
const [pin, cwd, command, ...args] = process.argv.slice(2);
try {
  if (Bun.version !== pin) throw new Error(`source-first: expected Bun ${pin}, found ${Bun.version}`);
  process.chdir(cwd);
  process.env.PWD = cwd;
  if (!["cli", "context", "turns", "evidence", "history", "worktrees"].includes(command)) throw new Error("source-first: invalid helper");
  const helper = await import(`./core/${command}.ts`);
  await helper.main(args);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = (error as { exitCode?: number } | undefined)?.exitCode ?? 1;
}
export {};
