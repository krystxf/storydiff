// Finding commands in the command menu: every word of the query, anywhere in a command's label, group,
// keywords or hint. Pure, so that Node can test it.

import type { DiffStatus } from '../../../lib/model.ts';

export type CommandGroup = 'Show' | 'Compare' | 'View' | 'Review' | 'Color' | 'Stories';

export type Command = {
  /** Unique in the menu: cmdk tells the items apart by it. */
  id: string;
  group: CommandGroup;
  label: string;
  run: () => void;
  /** The key, or a count, at the end of the line. */
  hint?: string;
  /** More words it is found by. */
  keywords?: string;
  /** Its shape takes the color of a result... */
  status?: DiffStatus;
  /** ...or of a seed. */
  tone?: string;
};

/** Without a query the stories would bury the commands, so only the first few show. */
const STORY_LIMIT = { idle: 6, searching: 50 } as const;

const getSearchText = (command: Command): string =>
  `${command.label} ${command.group} ${command.keywords ?? ''} ${command.hint ?? ''}`.toLowerCase();

/** The commands that have every word of the query, the stories after the rest. */
export const filterCommands = (commands: readonly Command[], query: string): Command[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = commands.filter((command) => words.every((word) => getSearchText(command).includes(word)));
  const stories = found.filter((command) => command.group === 'Stories');
  return [
    ...found.filter((command) => command.group !== 'Stories'),
    ...stories.slice(0, words.length ? STORY_LIMIT.searching : STORY_LIMIT.idle),
  ];
};

/** Consecutive commands of one group, for the menu's headings. */
export const groupCommands = (commands: readonly Command[]): { group: CommandGroup; commands: Command[] }[] =>
  commands.reduce<{ group: CommandGroup; commands: Command[] }[]>((groups, command) => {
    const last = groups.at(-1);
    if (last?.group === command.group) last.commands.push(command);
    else groups.push({ group: command.group, commands: [command] });
    return groups;
  }, []);
