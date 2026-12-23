// What to tell the user when a file cannot be imported. FFprobe's own words name demuxers and memory
// addresses; the reasons a user can act on are few. Returns a dictionary key, or null to keep the message.
const REASONS = [
  [/moov atom not found|EBML header parsing failed|Truncat|End of file/i, 'main.import_damaged'],
  [/Permission denied|Operation not permitted|EACCES|EPERM/i, 'main.import_no_permission'],
  [/No such file|ENOENT/i, 'main.import_missing'],
  [/Invalid data found|Unknown format|could not find codec parameters|ffprobe exited| @ 0x[0-9a-f]+\]/i, 'main.import_not_media'],
];
const importErrorKey = (error) => {
  const message = String(error?.message ?? error);
  if (/^spawn /.test(message)) return null; // FFprobe itself could not start: not the file's fault
  return REASONS.find(([pattern]) => pattern.test(message))?.[1] || null;
};
module.exports = { importErrorKey };
