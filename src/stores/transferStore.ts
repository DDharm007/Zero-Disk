import { create } from "zustand";
import type { TransferJobRecord, TransferProgressEvent } from "../types/transfers";

type TransferStore = {
  jobs: TransferJobRecord[];
  speeds: Record<string, number>;
  setJobs: (jobs: TransferJobRecord[]) => void;
  applyProgress: (event: TransferProgressEvent) => void;
  applyState: (job: TransferJobRecord) => void;
};

export const useTransferStore = create<TransferStore>((set) => ({
  jobs: [],
  speeds: {},

  setJobs: (jobs) => set({ jobs }),

  applyProgress: (event) =>
    set((state) => {
      const exists = state.jobs.some((j) => j.id === event.job.id);
      const jobs = exists
        ? state.jobs.map((j) => (j.id === event.job.id ? event.job : j))
        : [event.job, ...state.jobs];
      return {
        jobs,
        speeds: {
          ...state.speeds,
          [event.job.id]: event.speedBytesPerSec,
        },
      };
    }),

  applyState: (job) =>
    set((state) => {
      const exists = state.jobs.some((j) => j.id === job.id);
      const jobs = exists
        ? state.jobs.map((j) => (j.id === job.id ? job : j))
        : [job, ...state.jobs];
      const nextSpeeds = { ...state.speeds };
      if (["Completed", "Failed", "Cancelled", "Paused"].includes(job.status)) {
        delete nextSpeeds[job.id];
      }
      return { jobs, speeds: nextSpeeds };
    }),
}));
