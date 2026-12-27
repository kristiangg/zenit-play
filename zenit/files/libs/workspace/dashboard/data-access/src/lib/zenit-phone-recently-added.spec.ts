import type { PlaylistMeta } from '@iptvnator/shared/interfaces';
import { loadPhoneRecentlyAdded } from './zenit-phone-recently-added';

const playlist = { _id: 'p1', title: 'Mi lista' } as PlaylistMeta;
const row = (id: number, added: string) => ({
    id,
    xtream_id: id,
    title: `T${id}`,
    category_id: '5',
    poster_url: '',
    added,
});

function source(loaded: string[] = []) {
    const rows: Record<string, unknown[]> = {
        movie: [row(1, '1700000000'), row(2, ''), row(3, '1700000300')],
        series: [row(4, '1700000200')],
    };
    return {
        hasContent: jest.fn(async (_id: string, kind: string) =>
            loaded.includes(kind)
        ),
        getPlaylist: jest.fn(async () => ({ id: 'p1' })),
        getContent: jest.fn(async (_id: string, _c: unknown, kind: string) =>
            kind in rows ? rows[kind] : []
        ),
    };
}
type Source = Parameters<typeof loadPhoneRecentlyAdded>[0];
const load = (
    from: ReturnType<typeof source>,
    options: { limit: number; download: boolean; signal?: AbortSignal }
) => loadPhoneRecentlyAdded(from as unknown as Source, [playlist], options);
const ids = (items: { xtream_id?: unknown }[]) =>
    items.map((item) => item.xtream_id);

describe('loadPhoneRecentlyAdded', () => {
    it('no pide nada al proveedor si Inicio ya enseña algo', async () => {
        const from = source();
        expect(await load(from, { limit: 20, download: false })).toEqual([]);
        expect(from.getContent).not.toHaveBeenCalled();
    });

    it('usa lo que ya esté cargado, sin pedir lo demás', async () => {
        const from = source(['series']);
        expect(ids(await load(from, { limit: 20, download: false }))).toEqual([
            4,
        ]);
        expect(from.getContent).toHaveBeenCalledTimes(1);
    });

    it('mezcla películas y series, lo más nuevo primero y sin fecha al final', async () => {
        const from = source();
        expect(ids(await load(from, { limit: 20, download: true }))).toEqual([
            3, 4, 1, 2,
        ]);
        expect(ids(await load(from, { limit: 2, download: true }))).toEqual([
            3, 4,
        ]);
    });

    it('si falla una de las dos listas, enseña la otra', async () => {
        const from = source();
        from.getContent.mockImplementationOnce(() =>
            Promise.reject(new Error('sin red'))
        );
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        expect(ids(await load(from, { limit: 20, download: true }))).toEqual([
            4,
        ]);
    });

    it('al salir de Inicio no empieza ninguna descarga', async () => {
        const from = source();
        const request = new AbortController();
        request.abort();
        await load(from, {
            limit: 20,
            download: true,
            signal: request.signal,
        });
        expect(from.getContent).not.toHaveBeenCalled();
    });
});
