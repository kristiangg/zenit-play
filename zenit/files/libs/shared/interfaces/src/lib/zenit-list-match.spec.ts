import { matchTitlesInList } from './zenit-list-match';

const match = async (
    title: string,
    year: number | null,
    rows: string[]
): Promise<string | undefined> =>
    (await matchTitlesInList([{ title, year }], rows, (row) => row)).get(0)
        ?.row;

describe('matchTitlesInList', () => {
    it('encuentra el título aunque cambien acentos, mayúsculas o etiquetas', async () => {
        expect(
            await match('Física o química', 2026, ['FISICA O QUIMICA'])
        ).toBe('FISICA O QUIMICA');
        expect(await match('El Don', 2026, ['Otra', 'El Don (2026)'])).toBe(
            'El Don (2026)'
        );
    });

    it('no da por buena la película de otro año', async () => {
        expect(await match('Dune', 2026, ['Dune (1984)', 'Dune 2021'])).toBe(
            undefined
        );
        expect(await match('Dune', 2021, ['Dune', 'Dune (2021)'])).toBe(
            'Dune (2021)'
        );
    });

    it('una serie vale con el año de una temporada posterior', async () => {
        const found = await matchTitlesInList(
            [{ title: 'Monstruo', year: 2022, series: true }],
            ['Monstruo (1996)', 'Monstruo (2026)'],
            (row) => row
        );
        expect(found.get(0)?.row).toBe('Monstruo (2026)');
    });

    it('no confunde un título con otro más largo', async () => {
        expect(await match('Dune', 2021, ['Dune: Parte dos (2024)'])).toBe(
            undefined
        );
    });

    it('sin letras latinas también busca', async () => {
        expect(await match('Лейка', null, ['Otra', 'Лейка'])).toBe('Лейка');
    });

    it('100.000 títulos sin pararse mucho en ninguno', async () => {
        const rows = Array.from(
            { length: 100000 },
            (_, i) => `Título ${i} (2020)`
        );
        rows.push('Vengadores: Doomsday (2026)');
        expect(await match('Vengadores: Doomsday', 2026, rows)).toBe(
            'Vengadores: Doomsday (2026)'
        );
    });

    it('al parar no devuelve nada a medias', async () => {
        const rows = Array.from({ length: 200000 }, () => 'Dune (2021)');
        const found = await matchTitlesInList(
            [{ title: 'Dune', year: 2021 }],
            rows,
            (row) => row,
            () => true
        );
        expect(found.size).toBe(0);
    });
});
