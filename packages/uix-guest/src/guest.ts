/*
Copyright 2022 Adobe. All rights reserved.
This file is licensed to you under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License. You may obtain a copy
of the License at http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under
the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
OF ANY KIND, either express or implied. See the License for the specific language
governing permissions and limitations under the License.
*/

/* eslint @typescript-eslint/no-explicit-any: "off" */
import type {
  HostConnection,
  NamedEvent,
  CrossRealmObject,
  VirtualApi,
  RemoteMethodInvoker,
  HostMethodAddress,
  GuestApis,
} from "@adobe/uix-core";
import {
  Emitter,
  formatHostMethodAddress,
  makeNamespaceProxy,
  connectParentWindow,
  timeoutPromise,
  quietConsole,
} from "@adobe/uix-core";
import { debugGuest } from "./debug-guest.js";

/**
 * @public
 */
export type GuestEvent<
  Type extends string = string,
  Detail = Record<string, unknown>
> = NamedEvent<
  Type,
  Detail &
    Record<string, unknown> & {
      guest: Guest<any>;
    }
>;

/**
 * @public
 */
export type AppConnection = {
  outgoing: GuestApis;
  incoming: GuestApis;
  sharedContext: Record<string, unknown>;
};

/**
 * @public
 */
export type GuestEventContextChange = GuestEvent<
  "contextchange",
  { context: Record<string, unknown> }
>;

/** @public */
export type GuestEventBeforeConnect = GuestEvent<"beforeconnect">;
/** @public */
export type GuestEventConnected = GuestEvent<"connected">;
/** @public */
export type GuestEventError = GuestEvent<"error", { error: Error }>;

/**
 * @public
 */
export type GuestEvents =
  | GuestEventContextChange
  | GuestEventBeforeConnect
  | GuestEventConnected
  | GuestEventError;

/**
 * @public
 */
export interface GuestConfig {
  /**
   * String slug identifying extension. This may need to use IDs from an
   * external system in the future.
   */
  id: string;
  /**
   * Set debug flags on all libraries that have them, and add loggers to SDK
   * objects. Log a lot to the console.
   */
  debug?: boolean;
  /**
   * Time out and stop trying to reach the host after this many milliseconds
   */
  timeout?: number;
  /**
   * Pass rejections from host API calls straight through to the caller,
   * without retrying.
   *
   * @remarks By default, when a call on {@link Guest.host} rejects, the Guest
   * waits 500ms and invokes the host method again, until it succeeds. This
   * hides application errors (such as a validation error thrown by the host
   * method) and can run the host method, and its side effects, many times.
   *
   * When `true`, each call on {@link Guest.host} invokes the host method
   * exactly once, and a rejection is propagated to the caller as is. This
   * disables retries for all invocation failures, including transport errors
   * and calls made before the host has provided the method. The 10 second
   * call timeout and the initial connection handshake are not affected.
   *
   * @defaultValue false
   */
  transparentError?: boolean;
}

/**
 * A `Map` representing the {@link @adobe/uix-host#HostConfig.sharedContext}
 * object.
 *
 * @remarks While the Host object is a plain JavaScript object. the `sharedContext` in the Guest object implements the {@link https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Map | Map} interface.
 *
 * @example
 * In the host app window, the Host object shares context:
 * ```javascript
 *host.shareContext({
 *  someAuthToken: 'abc'
 *});
 * ```
 *
 * After the `contentchange` event has fired in the guest window:
 * ```javascript
 * guest.sharedContext.get('someAuthToken') === 'abc'
 * ```
 * @public
 */
export class SharedContext<T> {
  private _map: Map<string, unknown>;
  constructor(values: T) {
    this.reset(values);
  }
  private reset(values: T) {
    this._map = new Map(Object.entries(values));
  }
  /**
   * @public
   * Retrieve a copy of a value from the {@link @adobe/uix-host#HostConfig.sharedContext} object. *Note that this is not a reference to any actual objects from the parent. If the parent updates an "inner object" inside the SharedContext, that change will not be reflected in the Guest!*
   */
  get(key: Extract<keyof T, string>) {
    return this._map.get(key) as T[keyof T];
  }
}

/**
 * Generic Guest object, with methods shared by all types of Guest.
 * @internal
 */
export class Guest<
  App extends AppConnection
  //Incoming extends object = VirtualApi
> extends Emitter<GuestEvents> {
  /**
   * Shared context has been set or updated.
   * @eventProperty
   */
  public contextchange: GuestEventContextChange;
  /**
   * About to attempt connection to the host.
   * @eventProperty
   */
  public beforeconnect: GuestEventBeforeConnect;
  /**
   * Host connection has been established.
   * @eventProperty
   */
  public connected: GuestEventConnected;
  /**
   * Host connection has failed.
   * @eventProperty
   */
  public error: GuestEventError;
  /**
   * {@inheritdoc SharedContext}
   */
  sharedContext: SharedContext<App["sharedContext"]>;
  /**
   * A guest (extension) configuration
   */
  configuration?: Record<string, unknown>;
  logger: Console = quietConsole;

  /**
   * @param config - Initializer for guest object, including ID.
   */
  constructor(config: GuestConfig) {
    super(config.id);
    if (typeof config.timeout === "number") {
      this.timeout = config.timeout;
    }
    this.transparentError = config.transparentError === true;
    if (config.debug) {
      this.logger = debugGuest(this);
    }
    this.addEventListener("contextchange", (event) => {
      this.sharedContext = new SharedContext(event.detail.context);
    });
  }
  /**
   * Proxy object for calling methods on the host.
   *
   * @remarks Any APIs exposed to the extension via {@link @adobe/uix-host#Port.provide}
   * can be called on this object. Because these methods are called with RPC,
   * they are all asynchronous, The return types of all Host methods will be
   * Promises which resolve to the value the Host method returns.
   * @public
   */
  host: App["incoming"] = makeNamespaceProxy<App["incoming"]>(
    async (address) => {
      await this.hostConnectionPromise;
      try {
        const invoker = this.hostConnection.getRemoteApi().invokeHostMethod;
        const result = await timeoutPromise(
          () => `Calling ${formatHostMethodAddress(address)}`,
          this.transparentError
            ? invoker(address)
            : this.invokeAwaiter(invoker, address),
          10000
        );
        return result;
      } catch (e) {
        const error =
          e instanceof Error ? e : new Error(e as unknown as string);
        this.logger.error(error);
        throw error;
      }
    }
  );

  /**
   * @internal
   */
  private async invokeChecker<T>(
    invoker: RemoteMethodInvoker<unknown>,
    address: HostMethodAddress<unknown[]>
  ): Promise<unknown> {
    try {
      const res = await invoker(address);
      return new Promise((resolve) => resolve(res));
    } catch (e) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return this.invokeChecker(invoker, address);
    }
  }

  /**
   * @internal
   */
  private async invokeAwaiter(
    invoker: RemoteMethodInvoker<unknown>,
    address: HostMethodAddress<unknown[]>
  ): Promise<any> {
    const final = setTimeout(() => {
      return new Promise((resolve, reject) =>
        reject(`${address} doesn't exist`)
      );
    }, 20000);
    const res = await this.invokeChecker(invoker, address);
    return new Promise((resolve) => {
      clearTimeout(final);
      return resolve(res);
    }).catch((e) => {
      clearTimeout(final);
      return e;
    });
  }
  private timeout = 20000;
  private transparentError = false;
  protected hostConnectionPromise: Promise<CrossRealmObject<HostConnection>>;
  protected hostConnection!: CrossRealmObject<HostConnection>;
  /** @internal */
  protected getLocalMethods() {
    return {
      emit: (...args: Parameters<typeof this.emit>) => {
        this.logger.log(`Event "${args[0]}" emitted from host`);
        this.emit(...args);
      },
    };
  }
  /**
   * Accept a connection from the Host.
   * @returns A Promise that resolves when the Host has established a connection.
   * @deprecated It is preferable to use {@link register} for primary frames,
   * and {@link attach} for UI frames and other secondary frames, than to
   * instantiate a Guest and then call `.connect()` on it. The latter style
   * returns an object that cannot be used until it is connected, and therefore
   * risks errors.
   * @public
   */
  async connect() {
    return this._connect();
  }

  /**
   * @internal
   */
  async _connect() {
    this.emit("beforeconnect", { guest: this });
    try {
      const hostConnectionPromise = connectParentWindow<HostConnection>(
        {
          targetOrigin: "*",
          timeout: this.timeout,
          logger: this.logger,
        },
        this.getLocalMethods()
      );

      this.hostConnectionPromise = hostConnectionPromise;
      this.hostConnection = await this.hostConnectionPromise;
      this.emit("connected", { guest: this });
    } catch (e) {
      this.emit("error", { guest: this, error: e });
      this.logger.error("Connection failed!", e);
      throw e;
    }
    try {
      this.sharedContext = new SharedContext(
        await this.hostConnection.getRemoteApi().getSharedContext()
      );
    } catch (e) {
      this.emit("error", { guest: this, error: e });
      this.logger.error("getSharedContext failed!", e);
      throw e;
    }
    try {
      this.configuration = await this.hostConnection
        .getRemoteApi()
        .getConfiguration();
    } catch (e) {
      this.emit("error", { guest: this, error: e });
      this.logger.error("getConfiguration failed!", e);
      throw e;
    }

    // Notify parent iframe that guest is ready
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "guest-ready", guestId: this.id }, "*");
    }
  }
}
