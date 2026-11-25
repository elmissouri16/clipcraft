import { isLibraryPicture } from '../../../shared/graphicImageRefs.mjs';

export { graphicImageRefs, isLibraryPicture } from '../../../shared/graphicImageRefs.mjs';

// The library's pictures, for the inspector's picker: [{ id, name }].
export function libraryPictures(project) {
  return (project?.media || []).filter(isLibraryPicture).map((m) => ({ id: m.id, name: m.name || m.id }));
}
