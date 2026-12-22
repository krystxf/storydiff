import fs from 'node:fs';
import path from 'node:path';

export type EarlierBuild = {
  /** When it was made; null when there was no build. */
  from: Date | null;
  /** Put it back, unless a new build took its place or the folder was emptied. */
  restore: () => void;
};

/**
 * Take the index.json of an earlier Storybook build out of `staticDir` while a new one is made. A
 * build that writes to another folder, or writes nothing, then leaves no index.json, and the old
 * stories are not compared by mistake. (Looking at its date instead would stop the ones that only
 * restore a cached build, as Turborepo and Nx do: with the file gone, they bring it back.)
 */
export function setAsideEarlierBuild(staticDir: string): EarlierBuild {
  const file = path.join(staticDir, 'index.json');
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return { from: null, restore: () => {} };
  const content = fs.readFileSync(file);
  fs.rmSync(file);
  return {
    from: stat.mtime,
    restore: () => {
      if (fs.existsSync(file) || !fs.existsSync(staticDir) || !fs.readdirSync(staticDir).length) return;
      fs.writeFileSync(file, content);
      fs.utimesSync(file, stat.atime, stat.mtime);
    },
  };
}
