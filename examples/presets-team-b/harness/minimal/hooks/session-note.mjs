// Example Antigravity hook: notes the project root at session start.
// Registered by the agent adapter and run by the agent later, never during install.
console.error(`harness root: ${process.env.HARNESS_PROJECT_ROOT ?? '(unknown)'}`);
