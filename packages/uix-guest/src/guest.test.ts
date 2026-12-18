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

import { attach, register } from "./index";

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

describe("Guest host API calls", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockConnectParentWindow.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe("with transparentError: true", () => {
    it("rejects with the host's error after one invocation (attach)", async () => {
      const hostError = new Error("Invalid tags");
      const invokeHostMethod = jest.fn().mockRejectedValue(hostError);
      mockHostConnection(invokeHostMethod);

      const guest = await attach({ id: "ext", transparentError: true });
      const host = guest.host as RouterApi;

      await expect(host.router.navigateToSearch(searchOptions)).rejects.toBe(
        hostError
      );
      await jest.advanceTimersByTimeAsync(30000);

      expect(invokeHostMethod).toHaveBeenCalledTimes(1);
      expect(invokeHostMethod).toHaveBeenCalledWith({
        path: ["router"],
        name: "navigateToSearch",
        args: [searchOptions],
      });
      expect(jest.getTimerCount()).toBe(0);
    });

    it("rejects with the host's error after one invocation (register)", async () => {
      const hostError = new Error("Invalid tags");
      const invokeHostMethod = jest.fn().mockRejectedValue(hostError);
      mockHostConnection(invokeHostMethod);

      const guest = await register({
        id: "ext",
        methods: {},
        transparentError: true,
      });
      const host = guest.host as RouterApi;

      await expect(host.router.navigateToSearch(searchOptions)).rejects.toBe(
        hostError
      );
      await jest.advanceTimersByTimeAsync(30000);

      expect(invokeHostMethod).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    });

    it("resolves with the host's result after one invocation", async () => {
      const invokeHostMethod = jest.fn().mockResolvedValue("done");
      mockHostConnection(invokeHostMethod);

      const guest = await attach({ id: "ext", transparentError: true });
      const host = guest.host as RouterApi;

      await expect(host.router.navigateToSearch(searchOptions)).resolves.toBe(
        "done"
      );
      expect(invokeHostMethod).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe("by default", () => {
    it.each([
      ["omitted", {}],
      ["false", { transparentError: false }],
    ])(
      "retries a rejected call until it succeeds when transparentError is %s",
      async (_label, options) => {
        const invokeHostMethod = jest
          .fn()
          .mockRejectedValueOnce(new Error("not yet"))
          .mockRejectedValueOnce(new Error("not yet"))
          .mockResolvedValue("done");
        mockHostConnection(invokeHostMethod);

        const guest = await attach({ id: "ext", ...options });
        const host = guest.host as RouterApi;

        const call = host.router.navigateToSearch(searchOptions);
        await jest.advanceTimersByTimeAsync(1000);

        await expect(call).resolves.toBe("done");
        expect(invokeHostMethod).toHaveBeenCalledTimes(3);
      }
    );
  });

  it("keeps the setting per guest instance", async () => {
    const hostError = new Error("Invalid tags");
    const transparentInvoke = jest.fn().mockRejectedValue(hostError);
    const retryingInvoke = jest
      .fn()
      .mockRejectedValueOnce(hostError)
      .mockResolvedValue("done");
    mockHostConnection(transparentInvoke);
    const transparentGuest = await attach({
      id: "ext-a",
      transparentError: true,
    });
    mockHostConnection(retryingInvoke);
    const retryingGuest = await attach({ id: "ext-b" });

    const retryingCall = (
      retryingGuest.host as RouterApi
    ).router.navigateToSearch(searchOptions);
    await expect(
      (transparentGuest.host as RouterApi).router.navigateToSearch(
        searchOptions
      )
    ).rejects.toBe(hostError);
    await jest.advanceTimersByTimeAsync(500);

    await expect(retryingCall).resolves.toBe("done");
    expect(transparentInvoke).toHaveBeenCalledTimes(1);
    expect(retryingInvoke).toHaveBeenCalledTimes(2);
  });
});
