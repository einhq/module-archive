/** The serial queue the decisions run their commands through, each answered when a test says so. */
import type { DecisionTask, DuplicateDecisionHost } from '../duplicate-decisions.ts';

export const commandQueue = () => {
  const queued: { id: number; task: DecisionTask<unknown> }[] = [];
  const commands: string[] = [];
  let ids = 0;
  let answer: unknown;
  const host: Pick<DuplicateDecisionHost, 'queue' | 'exec'> = {
    queue: {
      enqueue: (task) => {
        queued.push({ id: ++ids, task: task as DecisionTask<unknown> });
        return ids;
      },
      cancel: (id) => {
        const at = queued.findIndex((each) => each.id === id);
        if (at < 0) return false;
        queued.splice(at, 1)[0].task.onCancel?.();
        return true;
      },
    },
    exec: <T>(command: string) => {
      commands.push(command);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer as T);
    },
  };
  /** Run the first task that waits, each of its commands answered with `next`. */
  const step = async (next: unknown) => {
    answer = next;
    const { task } = queued.shift()!;
    try {
      task.onDone(await task.run());
    } catch (error) {
      task.onFail(error as Error);
    }
  };
  return { host, step, commands, waiting: () => queued.length };
};
