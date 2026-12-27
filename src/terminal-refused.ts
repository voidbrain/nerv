/** Why a terminal was refused, with the HTTP status the page gets. */
export class TerminalRefused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
