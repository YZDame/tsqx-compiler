type CompileTask<T> = (signal: AbortSignal) => Promise<T>;

interface CoordinatorState<T> {
  pendingTask?: CompileTask<T>;
  controller?: AbortController;
  promise: Promise<T>;
}

export class CompileCoordinator<T> {
  private readonly states = new Map<string, CoordinatorState<T>>();

  run(
    key: string,
    task: CompileTask<T>,
    rerunIfBusy = false
  ): Promise<T> {
    const existing = this.states.get(key);
    if (existing) {
      if (rerunIfBusy) {
        existing.pendingTask = task;
        existing.controller?.abort();
      }
      return existing.promise;
    }

    const state: CoordinatorState<T> = { promise: Promise.resolve().then(runTasks) };

    const states = this.states;
    async function runTasks(): Promise<T> {
      let nextTask = state.pendingTask ?? task;
      try {
        while (true) {
          state.pendingTask = undefined;
          const controller = new AbortController();
          state.controller = controller;
          try {
            const result = await nextTask(controller.signal);
            if (!state.pendingTask) {
              return result;
            }
          } catch (error) {
            if (!state.pendingTask) {
              throw error;
            }
          }
          nextTask = state.pendingTask;
        }
      } finally {
        states.delete(key);
      }
    }

    this.states.set(key, state);
    return state.promise;
  }

  isRunning(key: string): boolean {
    return this.states.has(key);
  }
}
