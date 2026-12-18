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

import {
  attach,
  register,
  HOST_METHOD_NOT_PROVIDED,
  HostMethodNotProvidedError,
} from "./index";

// Replace the real postMessage handshake with a fake host connection.
jest.mock("@adobe/uix-core", () => {
  const actual = jest.requireActual("@adobe/uix-core");
  return {
    ...actual,
    connectParentWindow: jest.fn(),
  };
});

import { connectParentWindow } from "@adobe/uix-core";
const mockConnectParentWindow = connectParentWindow as jest.MockedFunction<
  typeof connectParentWindow
>;

type RouterApi = {
  router: { navigateToSearch(options: unknown): Promise<unknown> };
};

function mockHostConnection(invokeHostMethod: jest.Mock) {
  const remoteApi = {
    invokeHostMethod,
    getSharedContext: jest.fn().mockResolvedValue({}),
    getConfiguration: jest.fn().mockResolvedValue({}),
  };
  const hostConnection = { getRemoteApi: () => remoteApi };
  mockConnectParentWindow.mockResolvedValueOnce(hostConnection as never);
}

const searchOptions = { tags: ["not-a-tag"] };

// What a host sends when it has not provided the method, as it arrives
const notProvided = {
  code: HOST_METHOD_NOT_PROVIDED,
  message: 'Error in guest extension "ext": host. has no property "router"',
};

async function search(invokeHostMethod: jest.Mock) {
  mockHostConnection(invokeHostMethod);
  const guest = await attach({ id: "ext" });
  const call = (guest.host as RouterApi).router.navigateToSearch(searchOptions);
  // settle into a value, so a rejection is never unhandled while timers run
  return call.then(
    (value) => ({ value, error: undefined }),
    (error) => ({ value: undefined, error })
  );
}

describe("Guest host API calls", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockConnectParentWindow.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    ["a typed rejection", notProvided],
    [
      "an older host without the namespace",
      new Error(
        'Error in guest extension "ext": host. has no property "router"'
      ),
    ],
    [
      "an older host without the method",
      new Error(
        'Error in guest extension "ext": "host..navigateToSearch" is not a function'
      ),
    ],
  ])("retries until the method is provided: %s", async (_label, rejection) => {
    const invokeHostMethod = jest
      .fn()
      .mockRejectedValueOnce(rejection)
      .mockRejectedValueOnce(rejection)
      .mockResolvedValue("done");
    const outcome = search(invokeHostMethod);
    await jest.advanceTimersByTimeAsync(1000);

    expect(await outcome).toEqual({ value: "done", error: undefined });
    expect(invokeHostMethod).toHaveBeenCalledTimes(3);
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each([
    ["an error thrown by the host method", new Error("Invalid tags")],
    [
      "a TypeError inside the host method",
      new TypeError("tags.map is not a function"),
    ],
    [
      "another host assertion",
      new Error('Error in guest extension "ext": Method name required'),
    ],
  ])(
    "rejects after exactly one call for %s",
    async (_label, hostError: Error) => {
      const invokeHostMethod = jest.fn().mockRejectedValue(hostError);
      const outcome = search(invokeHostMethod);
      await jest.advanceTimersByTimeAsync(30000);

      expect((await outcome).error).toBe(hostError);
      expect(invokeHostMethod).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    }
  );

  it("stops retrying at the call deadline and leaves no timers", async () => {
    const invokeHostMethod = jest.fn().mockRejectedValue(notProvided);
    const outcome = search(invokeHostMethod);
    await jest.advanceTimersByTimeAsync(10000);

    const { error } = await outcome;
    expect(error).toBeInstanceOf(HostMethodNotProvidedError);
    expect(error.code).toBe(HOST_METHOD_NOT_PROVIDED);
    expect(error.message).toBe(notProvided.message);
    expect(invokeHostMethod).toHaveBeenCalledTimes(20);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("applies the same rule to a registered guest", async () => {
    const hostError = new Error("Invalid tags");
    const invokeHostMethod = jest.fn().mockRejectedValue(hostError);
    mockHostConnection(invokeHostMethod);
    const guest = await register({ id: "ext", methods: {} });

    await expect(
      (guest.host as RouterApi).router.navigateToSearch(searchOptions)
    ).rejects.toBe(hostError);
    expect(invokeHostMethod).toHaveBeenCalledTimes(1);
  });
});
