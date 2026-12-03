// Example hook: at session start, tells the agent where the work instructions are.
// Registered by the agent adapter and run by the agent later, never during install.
const dir = process.env.HARNESS_INSTRUCTIONS_DIR;
console.log(dir === undefined ? 'No instructions path.' : `Work instructions: ${dir}`);
