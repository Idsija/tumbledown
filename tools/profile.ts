// Prints the ground's height across the road at a few points, to check cliffs and banks.
import { buildTrack, naturalHeight } from '../src/track/course';
import { Terrain } from '../src/world/terrain';
const track = buildTrack();
const terrain = new Terrain(track);
for (const i of (process.argv[2] ?? '300').split(',').map(Number)) {
  const s = track.sample(i);
  const row: string[] = [];
  for (let lat = -24; lat <= 24; lat += 2) {
    const x = s.x + s.rx * lat,
      z = s.z + s.rz * lat;
    row.push(`${lat}:${terrain.heightAt(x, z).toFixed(1)}/${naturalHeight(x, z).toFixed(1)}`);
  }
  console.log(`sample ${i} at (${s.x.toFixed(0)}, ${s.z.toFixed(0)}) road y ${s.y.toFixed(1)} half ${s.half.toFixed(1)}\n  ` + row.join(' '));
}
