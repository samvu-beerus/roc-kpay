export type Logger = (message: string) => void;

export const consoleLog: Logger = (message) => console.log(`[${new Date().toISOString()}] ${message}`);
