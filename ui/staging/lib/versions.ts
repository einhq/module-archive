/**
 * The Look-alikes tab's groups and cards, from the near sets of `staging duplicates`: the sets
 * whose files that go are all plainly lesser versions of the one kept, together by what makes them
 * so and where they lie, and the others, for a person to judge. What each says, how a set's files
 * differ, the answers it takes and what they run. Pure, so all of it is tested without a page.
 */
import type { DuplicateLesser, DuplicateMember, DuplicateSet, DuplicateWhere } from '@archive/media/api';
import { baseName, countOf, formatBytes, formatClock, parentPath, shq } from '@ein/ui/lib';
import { formatTaken } from '../../media/lib/capture-time.ts';
import type { DecisionPlan } from './duplicate-decisions.ts';
import { countWord, dropsMember, gainWords, inWords, listOf, resolveCommands, separateCommand } from './duplicate-sets.ts';
import { type CategoryPlace, folderTrail } from './folders.ts';

/** Sets whose files that go are lesser versions of the ones kept, for the same reason and in the same folders. */
export type VersionGroup = { id: string; where: DuplicateWhere; lesser: DuplicateLesser; folders: string[]; sets: DuplicateSet[] };

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
/** How many files `members` are, their byte copies with them. */
const filesOf = (members: readonly DuplicateMember[]): number => sum(members.map((member) => 1 + member.copies.length));
const pixelsOf = (member: DuplicateMember): number => (member.width ?? 0) * (member.height ?? 0);
const membersOf = (set: DuplicateSet): DuplicateMember[] => [...set.existing, ...set.staged];

/** All of `count`, at the start of a line: "Both", "All three". */
const allOf = (count: number): string => count === 2 ? 'Both' : `All ${inWords(count)}`;

/** The files of `set` that go when `keep` is kept: those in the category that are alike to it. */
export const goesOf = (set: DuplicateSet, keep: string = set.keep): DuplicateMember[] => set.staged.filter((member) => member.inScope && dropsMember(set, keep, member.id));

/** How many files the removal of `sets` takes, their byte copies with them. */
export const goesIn = (sets: readonly DuplicateSet[]): number => sum(sets.map((set) => filesOf(goesOf(set))));

/** `sets` in the groups that can go at once, those with most first, and those a person judges one by one. */
export const groupVersions = (sets: readonly DuplicateSet[]): { groups: VersionGroup[]; judge: DuplicateSet[] } => {
  const groups = new Map<string, VersionGroup>();
  const judge: DuplicateSet[] = [];
  for (const set of sets) {
    if (!set.lesser || set.blocked === 'keep-not-writable') {
      judge.push(set);
      continue;
    }
    const folders = [...new Set(goesOf(set).map((member) => parentPath(member.path)))].sort();
    const id = `${set.where}:${set.lesser}:${folders.join('\n')}`;
    const group = groups.get(id) ?? { id, where: set.where, lesser: set.lesser, folders, sets: [] };
    groups.set(id, group);
    group.sets.push(set);
  }
  return { groups: [...groups.values()].sort((a, b) => b.sets.length - a.sets.length || (a.id < b.id ? -1 : 1)), judge };
};

/** What a group is: "10 smaller versions of library photos". */
export const groupTitle = ({ where, lesser, sets }: VersionGroup): string => {
  const one = sets.length === 1;
  if (lesser === 'recompressed') {
    return `${
      where === 'library' ? countOf(sets.length, 'library photo', 'library photos') : `${countOf(sets.length, 'photo', 'photos')} in this import`
    } saved again, compressed harder`;
  }
  return `${countOf(goesIn(sets), 'smaller version', 'smaller versions')} of ${
    where === 'library' ? (one ? 'a library photo' : 'library photos') : `${one ? 'a photo' : 'photos'} in this import`
  }`;
};

/** What a group's files lack beside the ones kept, which are kept, and what those gain. */
export const groupLine = ({ where, lesser, sets }: VersionGroup): string => {
  const goes = sets.flatMap((set) => goesOf(set));
  const share = Math.max(...sets.flatMap((set) => {
    const kept = membersOf(set).find((member) => member.id === set.keep);
    return kept && pixelsOf(kept) > 0 ? goesOf(set).map((member) => pixelsOf(member) / pixelsOf(kept)) : [];
  }));
  const one = goesIn(sets) === 1;
  const percent = Math.min(99, Math.max(1, one ? Math.round(share * 100) : Math.ceil(share * 100)));
  const pixels = lesser === 'recompressed' ? 'The same pixels in a smaller file' : `${one ? '' : 'At most '}${percent}% of the pixels`;
  const undated = goes.every((member) => !member.takenAt) ? ', and no date' : '';
  const kept = where === 'library' ? 'the library’s' : lesser === 'recompressed' ? 'the larger file' : 'the largest';
  const gains = gainWords(sets.flatMap((set) => set.carries));
  return `${pixels}${undated}. Keeps ${kept}${gains ? `, which gets ${one ? 'its' : 'their'} ${gains}` : ''}.`;
};

/** A staged file that can take the place of the library's, `instead`; `where` names the album that is in. */
type Substitute = { member: DuplicateMember; instead: DuplicateMember; where: string };

/**
 * A set as a person sees it: its files, those that stay first; which go when its first answer is
 * taken; and the staged file better than the library's, when there is one, with what it can be used for.
 */
export type VersionView = { members: DuplicateMember[]; keep: string; goes: ReadonlySet<string>; better: DuplicateMember | null; use: Substitute | null };

/** Whether `a` is the better picture: more pixels, or as many in a larger file of the same format. */
const betterThan = (a: DuplicateMember, b: DuplicateMember): boolean => {
  const [pa, pb] = [pixelsOf(a), pixelsOf(b)];
  if (pa === 0 || pb === 0) return false;
  return pa > pb * 1.01 || (pa >= pb * 0.99 && a.mimetype === b.mimetype && (a.size ?? 0) > (b.size ?? 0) * 1.1);
};

/**
 * How `set` is shown, keeping the file it keeps or the staged one `chosen`. Where a staged file is
 * better than the library's, that is the one that stays when it may take its place, and the
 * library's goes; when it may not, every file stays.
 */
export const viewOf = (set: DuplicateSet, chosen?: string): VersionView => {
  const keep = chosen !== undefined && set.where === 'inbox' && set.staged.some((member) => member.id === chosen) ? chosen : set.keep;
  const kept = membersOf(set).find((member) => member.id === keep);
  const gone = goesOf(set, keep);
  const better = kept?.place === 'library'
    ? gone.filter((member) => betterThan(member, kept)).sort((a, b) => pixelsOf(b) - pixelsOf(a) || (b.size ?? 0) - (a.size ?? 0))[0] ?? null
    : null;
  const use = better && kept?.replaceable ? { member: better, instead: kept, where: kept.album?.name ?? 'the library' } : null;
  const goes = new Set((use ? [...goesOf(set, use.member.id), use.instead] : better ? [] : gone).map((member) => member.id));
  const first = use ? use.member.id : keep;
  const rank = (member: DuplicateMember) => member.id === first ? 0 : goes.has(member.id) ? 2 : 1;
  const members = membersOf(set).map((member, at) => ({ member, at })).sort((a, b) => rank(a.member) - rank(b.member) || a.at - b.at).map(({ member }) => member);
  return { members, keep, goes, better, use };
};

/** How many of the files that stay could each be the original of one that goes. */
const originalsOf = (view: VersionView): number => {
  const gone = view.members.filter((member) => view.goes.has(member.id));
  return view.members.filter((member) => !view.goes.has(member.id) && gone.some((lesser) => member.alike?.includes(lesser.id) || lesser.alike?.includes(member.id))).length;
};

/** Which question a set puts to a person, and what tells its answer. */
export const judgeWords = (set: DuplicateSet, view: VersionView): { title: string; about: string } => {
  const kept = view.members.find((member) => member.id === view.keep);
  const count = view.members.length;
  const versions = `${inWords(count).replace(/^./, (letter) => letter.toUpperCase())} versions of one photo`;
  const alike = set.score === undefined ? '' : `${Math.round(set.score * 100)}% alike.`;
  if (view.better && kept) {
    const share = Math.floor((pixelsOf(kept) / pixelsOf(view.better)) * 100);
    const what = share < 99 ? `The library’s has ${Math.max(1, share)}% of its pixels.` : 'The library’s has as many pixels, compressed harder.';
    return {
      title: 'Better than the one in the library',
      about: view.use ? what : `${what} You cannot put this one in its place${kept.album ? ` in ${kept.album.name}` : ''}.`,
    };
  }
  if (set.blocked === 'keep-not-writable') {
    const gains = gainWords(set.carries);
    return { title: versions, about: `The one kept would get the others’ ${gains ?? 'details'}, and you may not change it.` };
  }
  const originals = originalsOf(view);
  if (set.flags.includes('several-originals') && originals > 1) {
    const one = view.goes.size === 1;
    return {
      title: `${one ? 'A smaller version' : `${countOf(view.goes.size, 'smaller version', 'smaller versions')}`} of one of ${inWords(originals)} photos`,
      about: `${one ? 'It' : 'They'} could come from ${originals === 2 ? 'either of the two, so both' : `any of the ${inWords(originals)}, so all`} stay.`,
    };
  }
  const goes = view.members.filter((member) => view.goes.has(member.id));
  // A time somebody typed is not lost: the one kept gets it.
  if (kept && goes.length > 0 && dateRank(kept) < DATED && goes.some((member) => dateRank(member) >= DATED && member.takenAtSource !== 'manual')) {
    return { title: versions, about: `Only ${goes.length === 1 && count === 2 ? 'the smaller one' : 'one that would go'} knows when it was taken.` };
  }
  return { title: versions, about: alike };
};

/** How far a file's date is to be trusted: typed by hand, from its GPS, its camera or a sidecar; read from its name; or none. */
const DATE_RANKS: Record<string, number> = { manual: 5, gps: 4, camera: 3, sidecar: 2, name: 1 };
const DATED = 2;
const dateRank = (member: DuplicateMember): number => member.takenAt ? DATE_RANKS[member.takenAtSource ?? ''] ?? 1 : 0;

/** A file format as people call it. */
const formatOf = ({ mimetype }: DuplicateMember): string | undefined => {
  const subtype = (mimetype ?? '').split('/').pop()!.replace(/^x-/, '');
  return subtype === 'webp' ? 'WebP' : subtype === 'quicktime' ? 'MOV' : subtype ? subtype.toUpperCase() : undefined;
};

/** One value of a file beside the other files': `best` when it beats that of every file on the other side, `less` when it does not. */
type FactCell = { text: string; mark?: 'best' | 'less' };

/** One thing the files are compared by, a cell a file, in their order. */
type Fact = { label: string; cells: FactCell[] };

/** What is said of a file, `none` where it is not known, and how it counts where more is better. */
type FactRule = { label: string; text: (member: DuplicateMember) => string | undefined; none: string; value?: (member: DuplicateMember) => number };

const FACTS: FactRule[] = [
  { label: 'Name', text: (member) => member.name, none: '' },
  { label: 'Pixels', text: (member) => pixelsOf(member) > 0 ? `${member.width}×${member.height}` : undefined, none: 'not measured', value: pixelsOf },
  { label: 'File size', text: (member) => member.size === undefined ? undefined : formatBytes(member.size), none: 'not known', value: (member) => member.size ?? 0 },
  { label: 'Length', text: (member) => member.duration ? formatClock(member.duration) : undefined, none: 'not known', value: (member) => member.duration ?? 0 },
  { label: 'Format', text: formatOf, none: 'not known' },
  {
    label: 'Taken',
    text: (member) => member.takenAt ? `${formatTaken(member.takenAt, undefined, { seconds: true })}${member.takenAtSource === 'name' ? ', from its name' : ''}` : undefined,
    none: 'no date',
    value: dateRank,
  },
  { label: 'Camera', text: (member) => member.camera ? baseName(member.camera).replaceAll('-', ' ') : undefined, none: 'not known' },
];

/** Each value's mark, the files that stay against those that go: `best` is more than all of the other side, or where all stay, the most. */
const marksOf = (values: readonly number[], goes: readonly boolean[]): FactCell['mark'][] => {
  if (new Set(values).size < 2) return values.map(() => undefined);
  if (new Set(goes).size < 2) return values.map((value) => value === Math.max(...values) ? 'best' : 'less');
  return values.map((value, i) => values.every((other, k) => goes[k] === goes[i] || value > other) ? 'best' : 'less');
};

/**
 * How `members` differ, those in `goes` against those that stay: only what is not the same in all
 * of them, the better value marked, and the rest in one line.
 */
export const versionFacts = (members: readonly DuplicateMember[], goes: ReadonlySet<string>): { differ: Fact[]; same: string | null } => {
  const sides = members.map((member) => goes.has(member.id));
  const differ: Fact[] = [];
  const same: string[] = [];
  for (const { label, text, none, value } of FACTS) {
    const texts = members.map(text);
    if (new Set(texts).size === 1) {
      if (texts[0] !== undefined) same.push(texts[0]);
      continue;
    }
    const marks = value ? marksOf(members.map(value), sides) : [];
    differ.push({ label, cells: texts.map((each, i) => ({ text: each ?? none, ...(marks[i] ? { mark: marks[i] } : {}) })) });
  }
  return { differ, same: same.length > 0 ? `The same in ${allOf(members.length).toLowerCase()}: ${same.join(', ')}` : null };
};

/**
 * What each of `members` is called where there is no room for its path: "The library’s", or the
 * folder it is staged in; its longer side when several go by one name, and its own name when that is
 * the same too.
 */
export const versionNames = (category: CategoryPlace, members: readonly DuplicateMember[]): string[] => {
  const alone = (names: string[], name: string) => names.filter((each) => each === name).length === 1;
  const places = members.map((member) => member.place === 'library' ? 'The library’s' : folderTrail(category, parentPath(member.path)).name);
  const sides = members.map((member) => `${Math.max(member.width ?? 0, member.height ?? 0).toLocaleString()} px`);
  return members.map((member, at) => alone(places, places[at]) ? places[at] : pixelsOf(member) > 0 && alone(sides, sides[at]) ? sides[at] : member.name);
};

/** How a version's picture and file measure, in one line: "4000×3000, 3.1 MB". */
export const measures = (member: DuplicateMember): string =>
  [pixelsOf(member) > 0 ? `${member.width}×${member.height}` : null, member.size === undefined ? null : formatBytes(member.size)].filter(Boolean).join(', ');

/**
 * Which of a set's files a card shows when there are more than fit: the one kept, up to two that
 * go, and as many of the others as there is room for, in their order.
 */
export const shownOf = ({ members, goes }: VersionView, room: number): DuplicateMember[] => {
  if (members.length <= room) return members;
  const going = members.filter((member) => goes.has(member.id)).slice(0, Math.min(2, room - 1));
  const staying = members.filter((member) => !goes.has(member.id)).slice(0, room - going.length);
  const shown = new Set([...staying, ...going, ...members.filter((member) => goes.has(member.id))].slice(0, room));
  return members.filter((member) => shown.has(member));
};

/** What became of a group whose photos were all decided one by one, by whether each was kept as it is: "All ten looked at: 8 removed, 2 kept as they are". */
export const lookedAt = (kept: readonly boolean[]): string => {
  const both = kept.filter(Boolean).length;
  const said = [
    ...(both < kept.length ? [`${(kept.length - both).toLocaleString()} removed`] : []),
    ...(both > 0 ? [`${both.toLocaleString()} kept as ${both === 1 ? 'it is' : 'they are'}`] : []),
  ];
  return `${kept.length === 1 ? 'Looked at' : `${allOf(kept.length)} looked at`}: ${said.join(', ')}`;
};

/** What a set can be answered with. */
export type VersionAnswer = 'use' | 'remove' | 'both';

/** How the files that go compare with the one kept, to follow "Remove the". */
const lesserWord = (set: DuplicateSet, view: VersionView): string | null => {
  const kept = view.members.find((member) => member.id === view.keep);
  const goes = goesOf(set, view.keep);
  if (!kept || goes.length === 0 || pixelsOf(kept) === 0) return null;
  if (goes.every((member) => pixelsOf(member) > 0 && pixelsOf(member) < pixelsOf(kept))) return 'smaller';
  return goes.every((member) => pixelsOf(member) === pixelsOf(kept) && (member.size ?? Infinity) < (kept.size ?? 0)) ? 'compressed' : null;
};

/** The answers `set` takes, the one to suggest first: use the staged file in the library, remove what goes, keep every file. */
export const answersOf = (set: DuplicateSet, view: VersionView): { answer: VersionAnswer; label: string; main: boolean }[] => {
  const goes = goesOf(set, view.keep);
  const word = lesserWord(set, view);
  const all = `Keep ${allOf(view.members.length).toLowerCase()}`;
  const removes = view.better
    ? goes.length === 1 ? 'Remove this one' : `Remove ${allOf(goes.length).toLowerCase()}`
    : goes.length === 1
    ? (word ? `Remove the ${word} one` : set.where === 'library' ? 'Remove the staged one' : 'Remove the other one')
    : `Remove the ${word === null ? 'other ' : ''}${goes.length.toLocaleString()}${word === null ? '' : ` ${word} ones`}`;
  const removable = goes.length > 0 && set.blocked !== 'keep-not-writable';
  return [
    ...(view.use ? [{ answer: 'use' as const, label: `Use this one in ${view.use.where}`, main: true }] : []),
    ...(removable && !view.better ? [{ answer: 'remove' as const, label: removes, main: true }] : []),
    { answer: 'both' as const, label: all, main: !view.use && (!removable || view.better !== null) },
    ...(removable && view.better ? [{ answer: 'remove' as const, label: removes, main: false }] : []),
  ];
};

/** What the file kept gets from those removed, or null when nothing: "The one kept gets their description". */
export const gainsLine = (set: DuplicateSet, view: VersionView): string | null => {
  if (view.better || view.keep !== set.keep) return null;
  const goes = goesOf(set);
  const gains = gainWords(goes.flatMap((member) => member.carries));
  return gains ? `The one kept gets ${goes.length === 1 ? 'its' : 'their'} ${gains}.` : null;
};

const plan = (set: DuplicateSet, more: Omit<DecisionPlan, 'id' | 'kind'>): DecisionPlan => ({ id: set.key, kind: 'near', ...more });

/** One alike only to a file that goes is in this set, and may make one of its own with what stays. */
const leavesSome = (view: VersionView, goes: number): boolean => view.members.length - goes > 1;

/** The staged files of `set` but `without`, in the sets they are in once that is not staged: those alike to each other, one through another. */
const setsWithout = (set: DuplicateSet, without: DuplicateMember): DuplicateMember[][] => {
  const left = new Set(set.staged.filter((member) => member !== without));
  return [...left].flatMap((first) => {
    if (!left.delete(first)) return [];
    const one = [first];
    for (const member of one) for (const other of left) if (member.alike?.includes(other.id) && left.delete(other)) one.push(other);
    return [one];
  });
};

/** The staged file `use` names in the place of the library's, and the removal of the others that are alike to it. */
const usePlan = (category: string, set: DuplicateSet, view: VersionView, { member, instead, where }: Substitute): DecisionPlan => {
  const others = goesOf(set, member.id);
  return plan(set, {
    doing: `Putting ${member.name} in ${where}`,
    done: (dropped) =>
      `${member.name} is in ${where} now. ${
        dropped > 1 ? `The one it replaced and ${countWord('near', dropped - 1)} are in the trash` : 'The one it replaced is in the trash'
      }`,
    calls: [
      `staging replace ${shq(instead.path)} ${shq(member.path)}`,
      ...setsWithout(set, member).flatMap((one) => {
        const going = one.find((each) => others.includes(each));
        return going ? resolveCommands(category, [`near:${going.id}`], `--keep ${shq(member.id)}`) : [];
      }),
    ],
    files: 1 + filesOf(others),
    reread: leavesSome(view, view.goes.size),
  });
};

/** The removal of what goes of `set`, keeping what `view` keeps. */
const removePlan = (category: string, set: DuplicateSet, view: VersionView): DecisionPlan => {
  const goes = goesOf(set, view.keep);
  const files = filesOf(goes);
  return plan(set, {
    doing: `Removing ${countWord('near', files)}`,
    done: (dropped) => `${countWord('near', dropped)} removed`,
    calls: resolveCommands(category, [set.key], view.keep === set.keep ? '' : `--keep ${shq(view.keep)}`),
    files,
    reread: leavesSome(view, goes.length),
  });
};

/** Keep every file of `set`: no two of them are the same picture. Null for one with nothing to keep apart. */
const keepAllPlan = (set: DuplicateSet): DecisionPlan | null => {
  const command = separateCommand(set);
  if (!command) return null;
  const all = allOf(membersOf(set).length);
  return plan(set, { doing: `Keeping ${all.toLowerCase()}`, done: () => `${all} kept`, calls: [command], files: 0, undo: [`${command} --off`] });
};

/** What `answer` to `set`, seen as `view`, does; null when there is nothing to do. */
export const answerPlan = (category: string, set: DuplicateSet, view: VersionView, answer: VersionAnswer): DecisionPlan | null => {
  if (answer === 'both') return keepAllPlan(set);
  if (answer === 'remove') return removePlan(category, set, view);
  return view.use && usePlan(category, set, view, view.use);
};

/** The removal of what goes of `sets`, those of `group` not decided one by one. */
export const groupPlan = (category: CategoryPlace, group: VersionGroup, sets: readonly DuplicateSet[]): DecisionPlan => {
  const files = goesIn(sets);
  const where = group.folders.length === 1 ? ` from ${folderTrail(category, group.folders[0]).name}` : '';
  return {
    id: group.id,
    kind: 'near',
    doing: `Removing ${countWord('near', files)}${where}`,
    done: (dropped) => `${countWord('near', dropped)} removed${where}`,
    calls: resolveCommands(category.path, sets.map((set) => set.key)),
    files,
  };
};

/** What the tab holds, after its number of files: how many photos they are versions of, how many plainly go, and how many a person judges. */
export const versionsLine = (groups: readonly VersionGroup[], judge: readonly DuplicateSet[]): string => {
  const sets = [...groups.flatMap((group) => group.sets), ...judge];
  if (filesIn(sets) === 1) return `is a version of another photo. It ${judge.length > 0 ? 'needs your eye' : 'is plainly the lesser one'}.`;
  const lesser = goesIn(groups.flatMap((group) => group.sets));
  const said = [
    ...(lesser > 0 ? [`${inWords(lesser)} ${lesser === 1 ? 'is plainly a lesser version' : 'are plainly lesser versions'}`] : []),
    ...(judge.length > 0 ? [`${inWords(judge.length)} ${judge.length === 1 ? 'photo needs' : 'photos need'} your eye`] : []),
  ];
  return `are versions of ${inWords(sets.length)} ${sets.length === 1 ? 'photo' : 'photos'}. ${listOf(said).replace(/^./, (letter) => letter.toUpperCase())}.`;
};

/** The staged files of `sets`, as the tab's number counts them. */
export const filesIn = (sets: readonly DuplicateSet[]): number => sum(sets.map((set) => set.staged.filter((member) => member.inScope).length));
