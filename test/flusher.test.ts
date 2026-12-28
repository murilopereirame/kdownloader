import { afterEach, describe, expect, it, vi } from 'vitest';
import { Flusher } from '../src/server/flusher.js';

afterEach(() => void vi.restoreAllMocks());

describe('writing downloads to the disk', () => {
  /** Downloads for some seconds at the wanted speed, onto a disk with the given speed. */
  function simulate(wanted: number, disk: number) {
    let now = 0;
    let done = 0;
    let written = 0;
    let limit = 0;
    const waits: number[] = [];
    const limits: number[] = [];
    const pass = (ms: number) => {
      now += ms;
      done += (Math.min(wanted, limit || Infinity) * ms) / 1000;
    };
    const file = () => ({
      path: '/downloads/a.bin',
      done,
      limit: async (speed: number) => void limits.push((limit = speed)),
    });
    const flusher = new Flusher(
      () => new Map([[1, file()]]),
      async () => {
        const ms = ((done - written) / disk) * 1000;
        written = done;
        waits.push(ms);
        pass(ms);
      },
      () => now,
    );
    return {
      waits,
      limits,
      get speed() {
        return done / (now / 1000);
      },
      setWanted: (speed: number) => (wanted = speed),
      async run(rounds: number) {
        for (let i = 0; i < rounds; i++) {
          pass(1000);
          await flusher.run();
        }
      },
    };
  }

  it('never slows a download that the disk can take', async () => {
    const download = simulate(40e6, 80e6);
    await download.run(100);
    expect(download.limits).toEqual([]);
  });

  it('slows a download that is faster than the disk, but not much below it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const download = simulate(100e6, 20e6);
    await download.run(200);
    expect(Math.max(...download.waits.slice(20))).toBeLessThan(5000);
    expect(download.speed).toBeGreaterThan(12e6);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('takes the limit away when the site is slower than it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const download = simulate(100e6, 20e6);
    await download.run(50);
    download.setWanted(1e6);
    await download.run(40);
    expect(download.limits.at(-1)).toBe(0);
  });
});
