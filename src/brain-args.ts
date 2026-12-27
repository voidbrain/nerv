/**
 * Builds and reads the brain child process's argv flags (data home and test-only API endpoint overrides).
 */
import { underTestRunner } from './slicer.ts';

/** Command-line arguments passed when starting the brain child process. */
export function brainArgs(home: string | undefined, test: { modelsApi?: string; cloudApi?: string } = {}): string[] {
  if (!home) return [];
  return [
    home,
    ...(test.modelsApi ? [`--models-api=${test.modelsApi}`] : []),
    ...(test.cloudApi ? [`--cloud-api=${test.cloudApi}`] : []),
  ];
}

/** Reads the data home and test-only API overrides from the brain process's argv. */
export function readBrainArgs(argv: readonly string[]): {
  home: string | undefined;
  modelsApi: string | undefined;
  cloudApi: string | undefined;
} {
  const flag = (prefix: string) =>
    underTestRunner() ? argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length) : undefined;
  return {
    home: argv[2],
    modelsApi: flag('--models-api='),
    cloudApi: flag('--cloud-api='),
  };
}
