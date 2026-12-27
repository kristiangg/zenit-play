import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Media, UserData } from '@iptvnator/tv/util';
import {
    findRecommended,
    recommendationSeeds,
} from '../feature/src/zenit-recommended';

const media = (kind: Media['kind'], title: string, more = {}): Media => ({
    id: title,
    sourceId: 's',
    providerId: title,
    kind,
    title,
    raw: {},
    ...more,
});
const seen = (item: Media, updated: number) => ({
    item,
    updated,
    seconds: 100,
    duration: 1000,
});
const result = (id: number, title: string, original = title) => ({
    id,
    title,
    original_title: original,
    release_date: '2020-01-01',
});

describe('recommendationSeeds', () => {
    it('takes the last three titles, one per series and no channels', () => {
        const history = [
            seen(media('movie', 'Vieja (2001)'), 1),
            seen(media('episode', 'E1', { seriesTitle: 'Serie' }), 5),
            seen(media('live', 'La 1'), 9),
            seen(media('episode', 'E2', { seriesTitle: 'Serie' }), 6),
            seen(media('movie', 'Dos'), 4),
            seen(media('movie', 'Uno'), 7),
        ] as UserData['history'];
        assert.deepEqual(
            recommendationSeeds(history).map((m) => m.title),
            ['Uno', 'E2', 'Dos']
        );
    });
});

describe('findRecommended', () => {
    const seeds = [media('movie', 'Uno'), media('movie', 'Dos')];
    const signal = new AbortController().signal;

    it('alternates between seeds, once per title, whatever its name in the list', async () => {
        const lists = [
            [result(1, 'A'), result(2, 'Traducida', 'Original')],
            [result(3, 'C'), result(1, 'A'), result(4, 'No está')],
        ];
        const list = ['C', 'Original', 'A'];
        const found = await findRecommended(
            {
                zenitMatch: async (
                    _kind: string,
                    wanted: { title: string }[]
                ) =>
                    new Map(
                        wanted
                            .map(({ title }, i) => [i, title] as const)
                            .filter(([, title]) => list.includes(title))
                    ),
            } as never,
            {
                recommended: async (seed) =>
                    lists[seeds.indexOf(seed)] as never,
            },
            seeds,
            signal
        );
        assert.deepEqual(found, [
            ['movie', 'A'],
            ['movie', 'C'],
            ['movie', 'Original'],
        ]);
    });

    it('saves nothing when TMDB does not answer', async () => {
        assert.equal(
            await findRecommended(
                {} as never,
                { recommended: async () => undefined },
                seeds,
                signal
            ),
            undefined
        );
    });
});
