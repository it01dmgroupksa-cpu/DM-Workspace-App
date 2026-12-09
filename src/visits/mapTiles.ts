import RNBlobUtil from 'react-native-blob-util';
import {tileGrid, tileUrl, TILE, type TilePlace} from './visitStamp';

// The map tiles around a point, as data URLs: shown in the camera's corner and drawn into
// the photo (stampHtml.ts). OpenStreetMap asks apps to say who they are; tiles are kept for
// the session, so a salesman standing still fetches nothing again.
const cache = new Map<string, string>();
const USER_AGENT = 'DurarApp/1.0 (customer visit photo)';

async function tile(t: TilePlace): Promise<string | null> {
  const key = `${t.z}/${t.x}/${t.y}`;
  const known = cache.get(key);
  if (known) return known;
  try {
    const res = await RNBlobUtil.config({timeout: 15000}).fetch('GET', tileUrl(t), {
      'User-Agent': USER_AGENT,
    });
    if (res.info().status !== 200) return null;
    const src = `data:image/png;base64,${res.base64()}`;
    if (cache.size > 200) cache.clear();
    cache.set(key, src);
    return src;
  } catch {
    return null;
  }
}

export type MapTile = {src: string; left: number; top: number};
export async function mapTiles(lat: number, lng: number, size = TILE): Promise<MapTile[]> {
  const places = tileGrid(lat, lng, size);
  const srcs = await Promise.all(places.map(tile));
  return places
    .map((p, i) => (srcs[i] ? {src: srcs[i] as string, left: p.left, top: p.top} : null))
    .filter(Boolean) as MapTile[];
}
