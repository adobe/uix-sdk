/*
Copyright 2026 Adobe. All rights reserved.
This file is licensed to you under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License. You may obtain a copy
of the License at http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under
the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
OF ANY KIND, either express or implied. See the License for the specific language
governing permissions and limitations under the License.
*/

/**
 * The `code` of a {@link HostMethodNotProvidedError}.
 * @public
 */
export const HOST_METHOD_NOT_PROVIDED = "UIX_HOST_METHOD_NOT_PROVIDED";

/**
 * A call to a host method failed because the host has not provided that
 * namespace or method.
 * @public
 */
export class HostMethodNotProvidedError extends Error {
  readonly code = HOST_METHOD_NOT_PROVIDED;
  constructor(message: string) {
    super(message);
    this.name = "HostMethodNotProvidedError";
    Object.setPrototypeOf(this, HostMethodNotProvidedError.prototype);
  }
}

// The assertion messages of hosts which don't send HOST_METHOD_NOT_PROVIDED
const OLDER_HOST_MESSAGE =
  /^Error in guest extension ".*?": (?:host\.\S* has no property "|"host\.\S*" is not a function$)/;

/**
 * Convert a rejection received from the host into a
 * {@link HostMethodNotProvidedError}, or return undefined if it is some other
 * failure.
 * @internal
 */
export function toHostMethodNotProvidedError(
  reason: unknown
): HostMethodNotProvidedError | undefined {
  const { code, message } = (reason || {}) as {
    code?: unknown;
    message?: unknown;
  };
  if (
    typeof message === "string" &&
    (code === HOST_METHOD_NOT_PROVIDED || OLDER_HOST_MESSAGE.test(message))
  ) {
    return new HostMethodNotProvidedError(message);
  }
}
