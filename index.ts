// #!/usr/bin/env babel-node
// -*- coding: utf-8 -*-
/** @module nginx-web-node-plugin */
'use strict'
/* !
    region header
    [Project page](https://tsickert.com/nginx-web-node-plugin)

    Copyright Torben Sickert (info["~at~"]tsickert.com) 16.12.2012

    License
    -------

    This library written by Torben Sickert stands under a creative commons
    naming 4.0 international license.
    See https://creativecommons.org/licenses/by/4.0/deed.de
    endregion
*/
// region imports
import type {ChildProcess, ExecException} from 'child_process'
import type {
    CheckReachabilityOptions,
    ProcessCloseReason,
    ProcessErrorCallback,
    RecursivePartial
} from 'clientnode'
import type {PluginPromises, Services} from 'web-node/type'

import type {
    Configuration, PluginHandler, ServiceProcess, ServicePromisesState
} from './type'

import {
    exec as executeChildProcess, spawn as spawnChildProcess
} from 'child_process'
import {
    checkReachability as plainCheckReachability,
    checkUnreachability,
    CLOSE_EVENT_NAMES,
    getProcessCloseHandler,
    Logger,
    represent
} from 'clientnode'
import {Agent as HTTPSAgent} from 'https'
import {Agent as UndiciAgent} from 'undici'
// endregion
export const log = new Logger({name: 'web-node.nginx'})
// region plugins/classes
/**
 * Launches an application server und triggers all some pluginable hooks on
 * an event.
 */
// region api
/**
 * Start nginx's child process and return a Promise which observes this
 * service.
 * @param state - Application state.
 * @param state.configuration - Applications configuration.
 * @param state.configuration.applicationServer - Plugins configuration.
 * @param state.services - An object with stored service instances.
 * @returns A mapping to promises which correspond to the plugin specific
 * continues services.
 */
export const loadService = async ({
    configuration: {applicationServer: configuration}, services
}: ServicePromisesState): Promise<null | PluginPromises> => {
    if (services.nginx)
        return null

    const nginx: ServiceProcess = spawnChildProcess(
        'nginx',
        [],
        {
            cwd: process.cwd(),
            env: process.env,
            /*
                NOTE: No shell here since e.g. "dash" (default "/bin/sh" on
                debian) does not forward signals to its child so nginx could
                not be stopped.
            */
            stdio: 'inherit'
        }
    ) as ServiceProcess
    services.nginx = nginx

    nginx.reload = (): Promise<string> => {
        return new Promise<string>((
            resolve: (value: string) => void,
            reject: (reason: ExecException) => void
        ): ChildProcess =>
            executeChildProcess(
                'nginx -s reload',
                {env: process.env},
                (
                    error: ExecException | null,
                    standardOutput: string,
                    standardErrorOutput: string
                ) => {
                    if (error) {
                        (error as
                            (ExecException & {standardErrorOutput: string})
                        ).standardErrorOutput = standardErrorOutput
                        /*
                            eslint-disable
                            @typescript-eslint/prefer-promise-reject-errors
                        */
                        reject(error)
                        /*
                            eslint-enable
                            @typescript-eslint/prefer-promise-reject-errors
                        */
                    } else
                        resolve(standardOutput)
                }
            )
        )
    }

    let promise: null | Promise<ProcessCloseReason> =
        new Promise<ProcessCloseReason>((
            resolve: (value: ProcessCloseReason) => void,
            reject: (reason: Error) => void
        ) => {
            for (const closeEventName of CLOSE_EVENT_NAMES)
                nginx.on(
                    closeEventName,
                    getProcessCloseHandler(
                        resolve,
                        (
                            configuration.proxy.optional ?
                                resolve :
                                reject
                        ) as ProcessErrorCallback,
                        {reason: nginx, process: nginx}
                    )
                )
        })

    try {
        await checkReachability(configuration)
    } catch (error) {
        if (configuration.proxy.optional) {
            void log.warn(
                `Nginx couldn't be started (or at least`,
                `"${configuration.proxy.url}" could not be reached) but was`,
                'marked as optional.'
            )
            services.nginx = null
            promise = null
        } else
            throw new Error(
                'Could not acknowledge that nginx is running because ' +
                `"${configuration.proxy.url}" is not reachable: ` +
                represent(error),
                {cause: error}
            )
    }

    return {nginx: promise}
}
/**
 * Application will be closed soon.
 * @param state - Application state.
 * @param state.configuration - Applications configuration.
 * @param state.services - Application services.
 * @returns Given object of services.
 */
export const shouldExit = async (
    {configuration, services}: ServicePromisesState
): Promise<void> => {
    if (services.nginx?.kill) {
        services.nginx.kill('SIGINT')
        await checkReachability(configuration.applicationServer, true)
    }

    delete (services as {nginx?: Services['nginx']}).nginx
}
// endregion
// region helper
/**
 * Check if a nginx server is currently (not) running.
 * @param serverConfiguration - Mutable by plugins extended configuration
 * object.
 * @param inverse - Boolean indicating if we should check for reachability or
 * un-reachability.
 * @param givenOptions - Tools reachability options to configure how to check
 * for reachability.
 * @returns A promise which will be resolved if a request to given url has
 * (not) finished, otherwise returned promise will be rejected.
 */
export const checkReachability = (
    serverConfiguration: Configuration['applicationServer'],
    inverse = false,
    givenOptions: RecursivePartial<CheckReachabilityOptions> = {}
): Promise<Error | null | Promise<Error | null> | Response> => {
    if (serverConfiguration.proxy.url) {
        const isSSL = serverConfiguration.proxy.url.startsWith('https://')

        /*
            NOTE: Self-signed certificates should be accepted. Node's native
            "fetch" only respects a "dispatcher" while "node-fetch" uses an
            "agent".
        */
        const options: RecursivePartial<CheckReachabilityOptions> = {
            options: {
                redirect: 'manual',
                ...(isSSL ?
                    {
                        agent: new HTTPSAgent({rejectUnauthorized: false}),
                        dispatcher: new UndiciAgent(
                            {connect: {rejectUnauthorized: false}}
                        )
                    } :
                    {}
                )
            } as RequestInit,
            pollIntervalInSeconds: .1,
            statusCodes: [
                100, 101, 102,
                200, 201, 202, 203, 204, 205, 206, 207, 208, 226,
                300, 301, 302, 303, 304, 305, 306, 307, 308
            ],
            timeoutInSeconds: 3,
            wait: true,
            ...givenOptions
        }

        return (inverse ? checkUnreachability : plainCheckReachability)(
            serverConfiguration.proxy.url, options
        )
    }

    return Promise.resolve(null)
}
// endregion

export const nginx = {
    loadService,
    shouldExit,

    checkReachability
} as PluginHandler
export default nginx
// endregion
