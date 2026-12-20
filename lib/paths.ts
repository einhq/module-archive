/**
 * Where the archive keeps its content: one folder under `/archive` per kind of node it owns.
 * They are the `roots` in `mod.json`, which `mod setup` creates; `test/roots.test.ts` keeps the
 * two lists together. Import-free but for `@ein/paths`, so pages, bins and other modules can
 * import it.
 */
import { ARCHIVE_PATH } from '@ein/paths';

export const ALBUMS_ROOT = `${ARCHIVE_PATH}/albums`;
export const PEOPLE_ROOT = `${ARCHIVE_PATH}/people`;
/** Locations (`location` nodes) live under this prefix. */
export const LOCATIONS_ROOT = `${ARCHIVE_PATH}/locations`;
/** Cameras live under this prefix; one that records where it was links its device as its child `device`. */
export const CAMERAS_ROOT = `${ARCHIVE_PATH}/cameras`;
/**
 * Source files no single node owns, one folder per kind: a GEDCOM file, which describes many
 * people, is kept in `GENEALOGY_SOURCES`, and a document added as a source of someone, such as a
 * scanned church record that may name others too, in `DOCUMENT_SOURCES`. A source with an owner
 * is kept under it instead.
 */
export const SOURCES_ROOT = `${ARCHIVE_PATH}/sources`;
export const GENEALOGY_SOURCES = `${SOURCES_ROOT}/genealogy`;
export const DOCUMENT_SOURCES = `${SOURCES_ROOT}/documents`;

/**
 * Whether `path` lies in the library: under `ALBUMS_ROOT`. A copy of a staged file is "already in
 * the library" only there, not in a home or another tree.
 */
export const isLibraryPath = (path: string): boolean => path.startsWith(`${ALBUMS_ROOT}/`);
