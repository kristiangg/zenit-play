/**
 * Zenit Play: columna fija de categorías en TV en directo (tres columnas:
 * categorías | canales | vista previa e información), para cambiar de
 * categoría sin tener que salir de la lista de canales.
 *
 * - Al pasar por una categoría, la lista de canales cambia sola.
 * - OK (o →) entra en sus canales; ← o Atrás desde los canales vuelve aquí.
 */
import { useEffect, useRef } from 'preact/hooks';
import { VirtualCollection } from '@iptvnator/tv/ui';
import type { TvModel } from './use-tv';
import { categoryKey, useLiveBrowse } from './use-live-browse';

const PREVIEW_DELAY = 250;

function focusFirst(selector: string): boolean {
    const target = Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
        (e) => !!e.offsetWidth
    );
    target?.focus();
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return !!target;
}

/** Lleva el foco a la categoría elegida (o a la primera visible). */
export function focusCategoryColumn(): void {
    requestAnimationFrame(() => {
        focusFirst('.zenit-cat-col .live-category[aria-pressed="true"]') ||
            focusFirst('.zenit-cat-col .live-category');
    });
}

/** Lleva el foco al canal elegido / en reproducción (o al primero). */
export function focusChannelColumn(tv: TvModel): void {
    requestAnimationFrame(() => {
        const ids = [tv.selected?.id, tv.playing?.id].filter(Boolean) as string[];
        for (const id of ids) {
            const el = Array.from(
                document.querySelectorAll<HTMLElement>('.live-layout .channel-pane .channel')
            ).find((e) => e.dataset.focus === id && !!e.offsetWidth);
            if (el) {
                el.focus();
                el.scrollIntoView({ block: 'nearest' });
                return;
            }
        }
        focusFirst('.live-layout .channel-pane .channel');
    });
}

export function LiveCategoryColumn({
    tv,
    browse,
}: {
    tv: TvModel;
    browse: ReturnType<typeof useLiveBrowse>;
}) {
    const timer = useRef<number>();
    // Tras OK en una categoría nueva: ir a sus canales cuando lleguen.
    const enterWhenLoaded = useRef<string | null>(null);

    useEffect(() => () => clearTimeout(timer.current), []);
    // Aviso de que hay más categorías arriba o abajo: solo mientras la primera
    // o la última no se ven enteras.
    const scroller = useRef<HTMLDivElement>(null);
    const wrap = useRef<HTMLDivElement>(null);
    const firstId = browse.categories[0]?.id;
    const lastId = browse.categories[browse.categories.length - 1]?.id;
    useEffect(() => {
        const el = scroller.current;
        const box = wrap.current;
        if (!el || !box) return;
        const fullyVisible = (id: string | undefined) => {
            if (id === undefined) return true;
            const button = [...el.querySelectorAll<HTMLElement>('.live-category')].find(
                (b) => b.dataset.focus === id
            );
            if (!button) return false;
            const r = button.getBoundingClientRect();
            const v = el.getBoundingClientRect();
            return r.top >= v.top - 2 && r.bottom <= v.bottom + 2;
        };
        const mark = () => {
            box.classList.toggle('zenit-more-above', !fullyVisible(firstId));
            box.classList.toggle('zenit-more-below', !fullyVisible(lastId));
        };
        mark();
        const late = window.setTimeout(mark, 600);
        el.addEventListener('scroll', mark, { passive: true });
        el.addEventListener('focusin', mark);
        window.addEventListener('resize', mark);
        return () => {
            clearTimeout(late);
            el.removeEventListener('scroll', mark);
            el.removeEventListener('focusin', mark);
            window.removeEventListener('resize', mark);
        };
    }, [browse.categories.length, firstId, lastId]);
    useEffect(() => {
        const wanted = enterWhenLoaded.current;
        if (wanted === null || tv.route.category !== wanted) return;
        if (!tv.catalog.items.length && !tv.catalogError) return;
        enterWhenLoaded.current = null;
        focusChannelColumn(tv);
    }, [tv.catalog.items, tv.catalogError, tv.route.category]);

    const show = (id: string) => {
        if (id === tv.route.category) return;
        tv.setRoute({ ...tv.route, category: id, query: '', page: 0 });
    };

    return (
        <section class="zenit-cat-col" aria-label="Categorías">
            <div class="channel-pane-header">
                <h2>Categories</h2>
            </div>
            <div ref={wrap} class="zenit-cat-wrap">
            <div class="zenit-cat-hint zenit-cat-hint-top" aria-hidden="true">▴ más categorías</div>
            <div
                ref={scroller}
                class="channels zenit-cat-scroll"
                onKeyDown={(event) => {
                    // En la última categoría, ▼ no salta a los canales.
                    const down = event.key === 'ArrowDown' || event.keyCode === 40;
                    if (down && (event.target as HTMLElement).dataset.focus === lastId) {
                        event.preventDefault();
                        event.stopPropagation();
                        return;
                    }
                    const right = event.key === 'ArrowRight' || event.keyCode === 39;
                    if (!right) return;
                    event.preventDefault();
                    event.stopPropagation();
                    clearTimeout(timer.current);
                    const id = (event.target as HTMLElement).dataset.category;
                    if (id !== undefined && id !== tv.route.category) {
                        enterWhenLoaded.current = id;
                        show(id);
                    } else focusChannelColumn(tv);
                }}
            >
                <VirtualCollection
                    layout="channels"
                    items={browse.categories}
                    restoreKey={categoryKey(tv.route.category)}
                    render={(category) => (
                        <button
                            class="live-category"
                            data-focus={category.id}
                            data-category={category.categoryId}
                            aria-pressed={category.categoryId === tv.route.category}
                            onFocus={() => {
                                clearTimeout(timer.current);
                                // Las bloqueadas con PIN solo se abren con OK.
                                if (
                                    (
                                        window as unknown as {
                                            __zenitOrg?: { needsPin(k: string, c: string): boolean };
                                        }
                                    ).__zenitOrg?.needsPin('live', category.categoryId)
                                )
                                    return;
                                timer.current = window.setTimeout(
                                    () => show(category.categoryId),
                                    PREVIEW_DELAY
                                );
                            }}
                            onClick={() => {
                                clearTimeout(timer.current);
                                if (category.categoryId === tv.route.category)
                                    focusChannelColumn(tv);
                                else {
                                    enterWhenLoaded.current = category.categoryId;
                                    show(category.categoryId);
                                }
                            }}
                        >
                            <strong>{category.name}</strong>
                            <span aria-hidden="true">›</span>
                        </button>
                    )}
                />
            </div>
            <div class="zenit-cat-hint zenit-cat-hint-bottom" aria-hidden="true">▾ más categorías</div>
            </div>
        </section>
    );
}
