// What the capture asks Storybook's channel server, to which the app is connected.

import type * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientRequest from 'effect/http/HttpClientRequest';
import * as HttpClientResponse from 'effect/http/HttpClientResponse';
import * as Option from 'effect/Option';
import * as Schedule from 'effect/Schedule';

/** What the Storybook channel server answers: none when it says no, or nothing in time. */
const ask = (server: string, method: 'GET' | 'POST', pathname: string, limit: Duration.Input) =>
  HttpClient.execute(HttpClientRequest.make(method)(server + pathname)).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((res) => res.text),
    Effect.timeout(limit),
    Effect.option,
    Effect.provide(FetchHttpClient.layer),
  );

/** The index of the app's stories, as JSON. */
export const storyIndex = (server: string) => ask(server, 'GET', '/index.json', '5 seconds');

/** Select a story; the channel server answers once the app reports it rendered (1 s budget per try). */
export const selectStory = (server: string, id: string, tries: number) =>
  ask(server, 'POST', `/select-story-sync/${encodeURIComponent(id)}`, '10 seconds').pipe(
    Effect.repeat({ until: Option.isSome, schedule: Schedule.spaced('250 millis'), times: tries - 1 }),
  );
