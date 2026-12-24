import { shq } from '@ein/ui/lib';

/** Where a location is, as the map's editor (`PositionShape`) draws it: a point, a circle or an outline. */
type Shape = { lat: number; lng: number; radius?: number; polygon?: { lat: number; lng: number }[] };

/** The commands that put the location at `path` at a shape drawn by hand, which provenance and any pending review then say (`geocode-location --drawn`). */
export const shapeCommands = (path: string, shape: Shape): string[] => {
  const position = shq(`${path}/position`);
  const ring = shape.polygon && shape.polygon.length >= 3 ? shape.polygon.map(({ lat, lng }) => ({ lat, lng })) : undefined;
  const radius = shape.radius && shape.radius > 0 ? ` --radius=${Math.round(shape.radius)}` : '';
  return [
    `position-set ${position} ${ring ? `--polygon ${shq(JSON.stringify(ring))}` : `--lat=${shape.lat} --lng=${shape.lng}${radius}`}`,
    `geocode-location ${shq(path)} --drawn`,
  ];
};
