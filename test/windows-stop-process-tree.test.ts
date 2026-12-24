import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windowsLauncherPath, windowsServiceAdapter, type ServiceContext } from '../src/node-lifecycle-execution.ts';

// B-487-T01: the launcher runs wscript -> cmd.exe -> node.exe; the stop must plan and end all three, and only them.
const context: ServiceContext = {
  userHome: 'C:\\Users\\tester',
  home: 'C:\\Users\\tester\\.nerv',
  source: 'C:\\Users\\tester\\nerv',
  node: 'C:\\Program Files\\nodejs\\node.exe',
  uid: 0,
};

const TABLE = [
  `1512|900|wscript.exe|"C:\\Windows\\System32\\wscript.exe" //B //Nologo "${windowsLauncherPath(context)}"`,
  '2776|1512|cmd.exe|cmd /d /c ""C:\\Program Files\\nodejs\\node.exe" --no-warnings "C:\\Users\\tester\\nerv\\src\\cli.ts" serve >> "C:\\Users\\tester\\.nerv\\service.log" 2>> "C:\\Users\\tester\\.nerv\\service-error.log""',
  '11192|2776|node.exe|"C:\\Program Files\\nodejs\\node.exe" --no-warnings "C:\\Users\\tester\\nerv\\src\\cli.ts" serve',
  '11300|11192|node.exe|"C:\\Program Files\\nodejs\\node.exe" worker.js',
  '4000|800|cmd.exe|cmd /c echo foreign',
  '4100|4000|node.exe|node C:\\other\\server.js',
  '4200|800|node.exe|node C:\\other\\app.js',
];

/** What a stop ends of the processes in `table`. */
async function endedOf(table: readonly string[]): Promise<number[]> {
  const killed: number[] = [];
  const run = async (program: string, args: string[]) => {
    if (program === 'powershell') {
      const script = args.join(' ');
      const names = [...script.matchAll(/\$_\.Name -eq '([^']+)'/g)].map((m) => m[1]!.toLowerCase());
      const out = table.filter((row) => names.includes(row.split('|')[2]!.toLowerCase())).join('\r\n');
      return { status: 0, out, err: '' };
    }
    if (program === 'taskkill') {
      killed.push(Number(args[1]));
      return { status: 0, out: 'SUCCESS', err: '' };
    }
    return { status: 0, out: 'SUCCESS', err: '' };
  };
  const host = windowsServiceAdapter(context, run as never, {});
  await host.command('unregister', {} as never);
  return killed.sort((a, b) => a - b);
}

test('Windows stop plans and ends wscript -> cmd -> node serve with its children, and no foreign process', async () => {
  assert.deepEqual(await endedOf(TABLE), [1512, 2776, 11192, 11300]);
});

// B-488: on 2026-12-24 the starter was gone while cmd and three node processes of the service ran on.
test('Windows stop ends the rest of the tree when the starter is already gone', async () => {
  const [, ...rest] = TABLE;
  assert.deepEqual(
    await endedOf([...rest, '11400|11192|node.exe|"C:\\Program Files\\nodejs\\node.exe" brain.js']),
    [2776, 11192, 11300, 11400],
  );
});
