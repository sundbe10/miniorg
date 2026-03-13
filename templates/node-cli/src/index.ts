export function createGreeting(name: string): string {
  const trimmedName = name.trim();
  const targetName = trimmedName.length > 0 ? trimmedName : 'world';

  return `Hello, ${targetName}!`;
}

export function runCli(args: string[], writer: (line: string) => void = console.log): number {
  const [name = 'world'] = args;
  writer(createGreeting(name));

  return 0;
}
