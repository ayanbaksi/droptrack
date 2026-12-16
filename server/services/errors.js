// A typed error the HTTP and socket layers turn into a status code and a JSON body.
export class AppError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
export const fail = (status, code, extra) => {
  throw new AppError(status, code, extra);
};
export const notFound = (what = 'not_found') => fail(404, what);
