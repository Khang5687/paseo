export function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/** A request's error in words: the client ends it with the request it belongs to. */
export function withoutRequestDetails(message: string): string {
  return message.replace(/ requestType=\S+(?: code=\S+)?$/, "");
}

/** A file whose folder is gone comes back as the system's own words for "not there". */
export function saysNoSuchFile(message: string): boolean {
  return message.startsWith("ENOENT:");
}
