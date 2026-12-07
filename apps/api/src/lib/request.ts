import { HttpError } from "./http-error.js";

export function requireRouteParam(value: string | string[] | undefined, name: string) {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }

  throw new HttpError(400, `Missing route parameter: ${name}.`, "MISSING_ROUTE_PARAM");
}
