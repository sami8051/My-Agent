// File parts for forms sent with expo/fetch (TASK-19D 1).
//
// expo/fetch's convertFormDataAsync accepts only strings, Blobs and objects
// with bytes(). A React Native `{ uri, name, type }` part throws
// "Unsupported FormDataPart implementation", so nothing leaves the phone.
// The installed getFormDataPartHeaders reads `name` and `type` from the entry
// itself (an expo-file-system File's own name may be a cache name and its type
// empty), so the part below carries our file name and type for the header.
// A failed read throws FileReadError, never a plain network failure.

export const FILE_READ_ERROR_MESSAGE = 'This file could not be read.';

export const FORM_PREPARE_ERROR_MESSAGE = 'This file could not be prepared to send.';

export interface UploadFileInput {
  uri: string;
  name: string;
  type: string;
}

/** The shape expo/fetch accepts as one form part. */
export interface FilePart {
  name: string;
  type: string;
  bytes(): Promise<Uint8Array>;
}

/** A file source with bytes(); expo-file-system's File has it. */
export interface ReadableSource {
  bytes(): Promise<Uint8Array>;
}

/** A part could not be read from the phone. */
export class FileReadError extends Error {
  constructor() {
    super(FILE_READ_ERROR_MESSAGE);
    this.name = 'FileReadError';
  }
}

export function isFileReadError(error: unknown): boolean {
  return error instanceof FileReadError || (error instanceof Error && error.name === 'FileReadError');
}

/**
 * One part expo/fetch accepts: our own file name and type in the part header,
 * and bytes() from the source file (expo-file-system File). A failed read is a
 * FileReadError.
 */
export function makeFilePart(source: ReadableSource, file: { name: string; type: string }): FilePart {
  return {
    name: file.name,
    type: file.type,
    bytes: async () => {
      try {
        const bytes = await source.bytes();
        if (!(bytes instanceof Uint8Array)) throw new Error('The file gave no bytes.');
        return bytes;
      } catch {
        throw new FileReadError();
      }
    },
  };
}

export type FormFactory = () => FormData;

/** POST /api/messages/audio: exactly two parts, in this order: message, then file. */
export function buildAudioForm(
  messageJson: unknown,
  filePart: FilePart,
  createForm: FormFactory = () => new FormData(),
): FormData {
  const form = createForm();
  form.append('message', JSON.stringify(messageJson));
  form.append('file', filePart as unknown as Blob);
  return form;
}

/** POST /api/uploads: one part named file. */
export function buildUploadForm(filePart: FilePart, createForm: FormFactory = () => new FormData()): FormData {
  const form = createForm();
  form.append('file', filePart as unknown as Blob);
  return form;
}

/**
 * True when a form has a part expo/fetch cannot turn into bytes (anything but
 * a string, a Blob or an object with bytes()). Checked before the request goes
 * out so it is never reported as an unreachable PC.
 */
export function hasInvalidFormPart(form: FormData): boolean {
  try {
    if (typeof form.entries !== 'function') return false;
    for (const [, entry] of form.entries()) {
      if (typeof entry === 'string') continue;
      if (entry instanceof Blob) continue;
      if (entry && typeof entry === 'object' && typeof (entry as { bytes?: unknown }).bytes === 'function') continue;
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * True for an error thrown while the body was being prepared (before anything
 * went on the network), such as an unsupported part or a file that could not
 * be read. Network failures stay false.
 */
export function isPreRequestFailure(error: unknown): boolean {
  if (isFileReadError(error)) return true;
  if (!(error instanceof Error)) return false;
  const text = error.message || '';
  if (/fetch failed|network request failed|network error|failed to fetch|aborted|timed? ?out/i.test(text)) return false;
  const cause = (error as { cause?: unknown }).cause;
  if (cause !== undefined && cause !== null) return false;
  if (/unsupported (?:formdatapart|formdata|bodyinit)/i.test(text)) return true;
  if (/unsupported formdatapart implementation|unsupported formdata implementation|unsupported bodyinit type/i.test(text)) return true;
  if (/bytes is not a function|not of type 'blob'|failed to execute 'append'/i.test(text)) return true;
  return false;
}
