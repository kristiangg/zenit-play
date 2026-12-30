/**
 * Textos de la interfaz de TV de IPTVnator en castellano.
 * EXACT: texto completo (sin espacios de los lados) → traducción.
 * PATTERNS: textos con partes variables (números, nombres, horas).
 */
export const EXACT: Record<string, string> = {
    // Navegación y cabeceras
    Home: 'Inicio',
    TV: 'TV',
    Movies: 'Películas',
    Series: 'Series',
    Favorites: 'Favoritos',
    'Sports today': 'Deportes hoy',
    History: 'Historial',
    Search: 'Buscar',
    Sources: 'Descargas',
    'My account': 'Mi cuenta',
    Settings: 'Ajustes',
    'Main navigation': 'Navegación principal',
    'Find your next story.': 'Busca qué ver',
    'Live television': 'TV en directo',
    'All sources': 'Todas las listas',
    'No source connected': 'Sin lista',
    'Update now': 'Actualizar ahora',
    'Up to date': 'Al día',
    'Downloading…': 'Descargando…',
    'Updating…': 'Actualizando…',
    'New list ready': 'Lista nueva preparada',
    'Not saved on this TV': 'No guardada en esta TV',
    'Not downloaded yet': 'Aún no descargada',
    'Update failed': 'No se pudo actualizar',
    'TV is offline': 'TV sin conexión',
    'TV service didn’t start': 'El servicio de la TV no arrancó',
    'Selected source': 'Lista seleccionada',
    XTREAM: 'XTREAM',
    channel: 'canal',
    title: 'título',
    '← Back': '← Atrás',

    // Inicio
    'YOUR OWN CINEMA': 'TU PROPIO CINE',
    'Make yourself at home.': 'Ponte cómodo.',
    'Live television, films and stories from your own sources. Pick something worth staying in for.':
        'Televisión en directo, películas y series de tu lista. Elige algo que merezca la pena.',
    'Explore title →': 'Ver ficha →',
    'Details →': 'Detalles →',
    'Featured title': 'Título destacado',
    'Featured viewing progress': 'Progreso del destacado',
    'Unfinished titles': 'Sin terminar',
    'Previous unfinished title': 'Anterior sin terminar',
    'Next unfinished title': 'Siguiente sin terminar',
    Watched: 'Visto',
    'Continue watching': 'Seguir viendo',
    'Watch a title or save a favorite to see it here, across all your sources.':
        'Mira algo o guarda un favorito y aparecerá aquí.',
    'Your screen, your sources.': 'Tu pantalla, tu lista.',
    'Add your first source': 'Configurar mi lista',
    'Favorite channels': 'Canales favoritos',
    'Saved films': 'Películas guardadas',
    'Saved series': 'Series guardadas',
    'Recent channels': 'Canales recientes',
    'From your source': 'De tu lista',
    FILM: 'PELÍCULA',
    MOVIE: 'PELÍCULA',
    SERIES: 'SERIE',
    LIVE: 'EN DIRECTO',
    'Connecting to your source…': 'Conectando con tu lista…',
    'Opening the title…': 'Abriendo…',
    'Cancel opening title': 'Cancelar',
    'Loading saved TV data…': 'Cargando…',
    'Retry reading saved data': 'Reintentar',
    'TMDB is unavailable. Showing provider information.':
        'TMDB no está disponible. Se muestra la información de tu lista.',
    'Retry metadata': 'Reintentar',

    // Catálogos
    'Search this source': 'Buscar en tu lista',
    Content: 'Contenido',
    'Content type': 'Tipo de contenido',
    Category: 'Categoría',
    'All categories': 'Todas las categorías',
    'No titles in this category. Try another category or search.':
        'No hay títulos en esta categoría. Prueba otra o busca.',
    'Sort by': 'Ordenar por',
    'Recently added': 'Añadidos recientemente',
    'Title · A–Z': 'Título · A–Z',
    'Provider order': 'Orden de la lista',
    'Best rated': 'Mejor valorados',
    'Uses update dates when added dates are unavailable.':
        'Si no hay fecha de alta, se usa la de actualización.',
    'Sort order was not saved. Free TV storage and retry.':
        'No se ha guardado el orden. Libera espacio en la TV y reinténtalo.',
    'Loading more…': 'Cargando más…',
    'Could not load titles. Check the connection and retry.':
        'No se han podido cargar los títulos. Revisa la conexión y reinténtalo.',
    'Catalog unavailable': 'Catálogo no disponible',
    Close: 'Cerrar',
    'Choose an option': 'Elige una opción',
    'Filter options': 'Filtrar opciones',
    'No matching options. Try another search.':
        'No hay coincidencias. Prueba otra búsqueda.',
    Options: 'Opciones',

    // Ficha
    'Your provider has not supplied a description for this title.':
        'Tu lista no trae descripción para este título.',
    'Read full description': 'Leer descripción completa',
    'Full description': 'Descripción completa',
    Description: 'Descripción',
    'Caught up · Watch again': 'Visto · Ver de nuevo',
    Start: 'Empezar',
    Continue: 'Continuar',
    '↺ Start over': '↺ Desde el principio',
    'Start over': 'Desde el principio',
    Episodes: 'Episodios',
    Season: 'Temporada',
    'Episode metadata is unavailable. Showing provider episodes.':
        'No hay información de episodios. Se muestran los de tu lista.',
    'Retry episode metadata': 'Reintentar',
    'No episodes were supplied for this series.':
        'Tu lista no trae episodios de esta serie.',
    'Watch again': 'Ver de nuevo',
    Resume: 'Continuar',
    'Watch now': 'Ver ahora',
    Unwatched: 'Sin ver',
    'Watch live': 'Ver en directo',
    'Next episode': 'Siguiente episodio',
    'Title actions': 'Acciones',
    Details: 'Detalles',
    '✓ Watched': '✓ Visto',
    'Viewing progress': 'Progreso',
    'More actions': 'Más acciones',
    'Mark unwatched': 'Marcar como no visto',
    'Mark watched': 'Marcar como visto',
    'Mark as unwatched': 'Marcar como no visto',
    'Mark as watched': 'Marcar como visto',
    'Reset progress': 'Borrar progreso',
    '♡ Add to favorites': '♡ Añadir a favoritos',
    '♥ Saved': '♥ Guardado',
    '♡ Save': '♡ Guardar',
    'Add to favorites': 'Añadir a favoritos',
    'Watch now ▶': 'Ver ahora ▶',
    '♡ Save channel': '♡ Guardar canal',
    '♥ Saved channel': '♥ Canal guardado',
    'Title information': 'Información',
    Creator: 'Creador',
    Creators: 'Creadores',
    Director: 'Dirección',
    Directors: 'Dirección',
    Actor: 'Reparto',
    Year: 'Año',
    Genre: 'Género',
    Country: 'País',
    'Playlist category': 'Categoría',
    Duration: 'Duración',
    'TMDB rating': 'Nota TMDB',
    'TMDB credits': 'Créditos TMDB',
    '& cast': 'y reparto',
    Biography: 'Biografía',
    Filmography: 'Filmografía',
    'FILMS & SERIES': 'PELÍCULAS Y SERIES',
    'Person filmography': 'Filmografía',
    'Loading filmography…': 'Cargando filmografía…',
    'Filmography is unavailable.': 'Filmografía no disponible.',
    'Retry filmography': 'Reintentar',
    'Choose a title to find it in this portal':
        'Elige un título para buscarlo en tu lista',
    'Could not finish the portal search. Check the connection and retry.':
        'No se pudo terminar la búsqueda. Revisa la conexión y reinténtalo.',
    'Retry portal search': 'Reintentar búsqueda',
    'Choose a version available in this portal:':
        'Elige una versión disponible en tu lista:',
    'Available versions': 'Versiones disponibles',
    'Year unavailable': 'Año desconocido',
    'No filmography is available for this person.':
        'No hay filmografía de esta persona.',
    'Enable TMDB metadata in Settings to view filmographies.':
        'Activa TMDB en Ajustes para ver filmografías.',
    'Could not find the series details. You can still continue this episode.':
        'No se encontraron los datos de la serie. Puedes seguir con este episodio.',
    'Retry series details': 'Reintentar',

    // TV en directo y guía
    Categories: 'Categorías',
    'Channel categories': 'Categorías de canales',
    'Choose a category': 'Elige una categoría',
    'Back to categories': 'Volver a categorías',
    'All channels': 'Todos los canales',
    Channels: 'Canales',
    Channel: 'Canal',
    'Select a channel to start preview': 'Elige un canal y pulsa OK para verlo',
    'Programme guide': 'Guía de programación',
    'TV Guide': 'Guía de TV',
    'Expand guide ↗': 'Ampliar guía ↗',
    'Open fullscreen': 'Pantalla completa',
    'Fullscreen ↗': 'Pantalla completa ↗',
    'Favorite channel': 'Canal favorito',
    'Now playing': 'Ahora',
    Playing: 'Reproduciendo',
    '● Playing': '● Reproduciendo',
    Paused: 'En pausa',
    '● Paused': '● En pausa',
    'No programme information supplied.': 'Sin información de programación.',
    'No description supplied.': 'Sin descripción.',
    'OK: switch channel · Back: close': 'OK: cambiar de canal · Atrás: cerrar',
    'OK: preview · OK again: fullscreen':
        'OK: elegir canal · OK otra vez: verlo',
    'Starting / paused': 'Pulsa OK para verlo',
    'IPTVnator TV': 'Zenit Play',
    'IPTVNATOR TV': 'ZENIT PLAY',
    'NOW WATCHING': 'VIENDO AHORA',
    'Con lo emitido': 'Con lo emitido',
    'Retry loading': 'Reintentar',
    'LIVE TELEVISION': 'TV EN DIRECTO',
    'Close guide ×': 'Cerrar guía ×',
    '← Back to guide': '← Volver a la guía',
    'Programme unavailable · Retry below': 'Programa no disponible · Reintenta abajo',
    'Loading programme…': 'Cargando programación…',
    'No programme supplied for this time': 'Sin programación a esta hora',
    'Loading channels…': 'Cargando canales…',
    'Retry channels': 'Reintentar',
    'No channels in this category.': 'No hay canales en esta categoría.',
    'Programme guide is disabled in Settings.':
        'La guía está desactivada en Ajustes.',
    'This source does not supply a programme guide.':
        'Tu lista no trae guía de programación.',
    Now: 'Ahora',
    'Previous day': 'Día anterior',
    '−1 day': '−1 día',
    'Earlier programmes': 'Programas anteriores',
    '← Earlier': '← Antes',
    'Later programmes': 'Programas siguientes',
    'Later →': 'Después →',
    'Next day': 'Día siguiente',
    '+1 day': '+1 día',
    'Opening channel…': 'Abriendo canal…',
    'Choose a channel': 'Elige un canal',
    'Live TV': 'TV en directo',
    'Programme description': 'Descripción del programa',
    'Programme refresh failed. Use Refresh guide to retry.':
        'No se pudo actualizar la guía. Pulsa «Actualizar guía».',
    'Only programmes supplied by this source are shown. Watch live opens the current broadcast.':
        'Solo se muestra la programación de tu lista. «Ver en directo» abre la emisión actual.',
    'Watch live ▶': 'Ver en directo ▶',
    'Back to programmes ↑': 'Volver a la programación ↑',
    'Refresh guide': 'Actualizar guía',
    'Close programme ×': 'Cerrar ×',
    'Programme dates': 'Días',
    'Earlier dates': 'Días anteriores',
    'Later dates': 'Días siguientes',
    Programmes: 'Programas',
    Programme: 'Programa',
    'Multi-channel programme guide': 'Guía de varios canales',
    'Expanded programme guide': 'Guía ampliada',
    'Channel browser': 'Lista de canales',
    'Close ×': 'Cerrar ×',
    'Retry playback': 'Reintentar',
    'Programme information is unavailable. Playback remains available.':
        'No hay programación, pero el canal se puede ver.',

    // Reproductor
    'Previous channel ·': 'Canal anterior ·',
    'Episode finished.': 'Episodio terminado.',
    'Playing the next episode…': 'Reproduciendo el siguiente episodio…',
    'Choose Next episode to continue.': 'Elige «Siguiente episodio» para seguir.',
    'Finding the next episode…': 'Buscando el siguiente episodio…',
    'Next episode is unavailable.': 'El siguiente episodio no está disponible.',
    'No next episode was supplied.': 'No hay siguiente episodio.',
    'Retry next episode': 'Reintentar',
    'Next episode ·': 'Siguiente episodio ·',
    'Watch again ▶': 'Ver de nuevo ▶',
    'Play ▶': 'Reproducir ▶',
    'Pause Ⅱ': 'Pausa Ⅱ',
    'Finding series…': 'Buscando la serie…',
    'Series details →': 'Ficha de la serie →',
    '−10 sec': '−10 s',
    '+10 sec': '+10 s',
    'Go to playlist': 'Ir a la lista',
    'Playback position': 'Posición',
    'Restoring saved position…': 'Volviendo a donde lo dejaste…',
    'Up next': 'A continuación',
    'Up next ·': 'A continuación ·',
    'OK to play · Back to hide': 'OK para ver · Atrás para ocultar',
    'Retry saving progress': 'Reintentar guardar el progreso',
    'This stream could not be played. Check codec, network and provider media headers. The API backend does not relay video.':
        'No se ha podido reproducir. Pulsa Reintentar.',
    'Viewing progress could not be saved. Free TV storage and retry.':
        'No se ha guardado el progreso. Libera espacio en la TV y reinténtalo.',
    'Playback could not resume.': 'No se ha podido continuar.',
    'This stream is not ready to seek. Try again after playback starts.':
        'Aún no se puede avanzar. Inténtalo cuando empiece a verse.',
    'Could not restore the saved position. It is preserved. Retry playback or choose a position on the timeline.':
        'No se pudo volver a donde lo dejaste. Reintenta o elige la posición en la barra.',
    'Playback could not be resolved. Check the source and retry.':
        'No se ha podido abrir. Reinténtalo.',
    'Playback could not be restarted.': 'No se ha podido empezar de nuevo.',
    'Retry start over': 'Reintentar',

    // Favoritos e historial
    'Retry favorite filter': 'Reintentar',
    'Favorite filter was not saved. Free TV storage and retry.':
        'No se ha guardado el filtro. Libera espacio y reinténtalo.',
    'Favorite sources': 'Listas de favoritos',
    'All playlists': 'Todas las listas',
    'No playlist selected': 'Ninguna lista',
    'Favorite type': 'Tipo',
    'Source unavailable': 'Lista no disponible',
    'No favorites in this playlist.': 'No hay favoritos en esta lista.',
    'Show all playlists': 'Ver todas las listas',
    'Save a channel to see it here.': 'Guarda un canal y aparecerá aquí.',
    'Save a series or episode to see it here.':
        'Guarda una serie o un episodio y aparecerá aquí.',
    'Save a movie to see it here.': 'Guarda una película y aparecerá aquí.',
    'Your viewing history is empty.': 'Aún no has visto nada.',
    'Browse movies': 'Ver películas',
    'Recently played across all sources, including watched titles.':
        'Lo último que has visto, incluido lo ya terminado.',
    'History pages': 'Páginas del historial',
    'Previous page': 'Página anterior',
    'Next page': 'Página siguiente',
    'Retry favorite': 'Reintentar',
    'Favorite was not saved. Free TV storage and retry.':
        'No se ha guardado el favorito. Libera espacio y reinténtalo.',
    'Retry viewing status': 'Reintentar',
    'Viewing status was not saved. Free TV storage and retry.':
        'No se ha guardado. Libera espacio y reinténtalo.',
    'Retry Home title': 'Reintentar',
    'Retry History title': 'Reintentar',
    'Retry previous channel': 'Reintentar',

    // Ajustes
    'Choose a category to adjust settings.': 'Elige qué quieres ajustar.',
    'Settings categories': 'Categorías de ajustes',
    Appearance: 'Apariencia',
    'Home composition': 'Pantalla de inicio',
    'Choose how titles appear on Home.': 'Cómo se ven los títulos en Inicio.',
    'Кинозал · Cinema': 'Cine',
    Cinema: 'Cine',
    Showcase: 'Escaparate',
    'Provider schedules': 'Programación de la lista',
    'Show programme information supplied by your TV provider.':
        'Muestra la programación que trae tu lista.',
    'Show provider programme guide': 'Mostrar la guía de programación',
    Playback: 'Reproducción',
    'Autoplay next episode': 'Siguiente episodio automático',
    'When an episode ends, the next one plays. The Up next card shows it shortly before the end.':
        'Al terminar un episodio empieza el siguiente. Poco antes del final se avisa con «A continuación».',
    '"Up next" card': 'Aviso «A continuación»',
    'Settings could not be saved.': 'No se han podido guardar los ajustes.',
    'Retry saving settings': 'Reintentar',
    'Save settings': 'Guardar ajustes',
    'Settings saved on this TV.': 'Ajustes guardados en esta TV.',
    'Metadata · TMDB': 'Información · TMDB',
    'Artwork & descriptions': 'Carátulas y descripciones',
    'Add movie and series artwork, descriptions, cast and episode information. When enabled, title searches go directly to TMDB. Playback stays with your provider.':
        'Añade carátulas, descripciones, reparto e información de episodios. Al activarlo, las búsquedas de títulos van a TMDB. El vídeo sigue saliendo de tu lista.',
    'Metadata is': 'La información está',
    'on this TV.': 'en esta TV.',
    enabled: 'activada',
    disabled: 'desactivada',
    'Use TMDB metadata': 'Usar información de TMDB',
    'TMDB API key or read access token': 'Clave de API o token de lectura de TMDB',
    'Metadata language': 'Idioma de la información',
    'Check TMDB key': 'Comprobar clave',
    'Save TMDB settings': 'Guardar',
    'This product uses the TMDB API but is not endorsed or certified by TMDB.':
        'Este producto usa la API de TMDB, pero TMDB no lo respalda ni lo certifica.',
    'TMDB could not validate this key. Check the key and connection.':
        'TMDB no acepta esta clave. Revisa la clave y la conexión.',
    'TMDB settings were not saved. Free TV storage and retry.':
        'No se ha guardado. Libera espacio y reinténtalo.',
    'Your remote': 'Tu mando',
    'Buttons & navigation': 'Botones y navegación',
    'Arrows move focus. OK selects. Back returns to categories, then to your last title.':
        'Las flechas mueven la selección. OK elige. Atrás vuelve a las categorías y después a lo último que veías.',
    'Right or OK opens a category. Left returns to categories. Text fields keep Left / Right for the caret; Up / Down leaves the field. Select lists keep Up / Down for choices.':
        'Derecha u OK abre una categoría. Izquierda vuelve a las categorías. En los campos de texto, Izquierda/Derecha mueven el cursor y Arriba/Abajo salen del campo. En las listas desplegables, Arriba/Abajo cambian la opción.',
    'Live: first OK starts preview; OK again opens fullscreen. Playback: Play / Pause, Rewind and Fast Forward are supported.':
        'Directo: el primer OK lo ve en pequeño y el segundo, a pantalla completa. Al reproducir funcionan Play/Pausa, Retroceder y Avanzar. Mantén pulsado OK sobre una película, serie o canal para añadirlo a favoritos (o quitarlo). Viendo un canal a pantalla completa, mantén pulsado OK para volver al canal anterior (también con ≡ si tu mando lo tiene).',
    'Favorites can stay on this TV or sync with the server library. Viewing progress stays on this TV. Native media compatibility must be checked on your device.':
        'Los favoritos, por dónde vas y el historial se guardan en tu cuenta: los tienes en todos tus aparatos.',
    Diagnostics: 'Diagnóstico',
    'Activity log': 'Estado de la app',
    'What this TV did recently, newest first. It stays after the app closes, and never records addresses, sign-in details or source names.':
        'Cómo está la app en esta tele. Si algo falla y te lo piden, abre el registro técnico: nunca guarda direcciones, contraseñas ni nombres de listas.',
    Refresh: 'Actualizar',
    'Clear log': 'Borrar registro',
    'Log entries': 'Entradas del registro',
    'No events yet.': 'Aún no hay nada.',
    "This TV’s service": 'Servicio de la app',
    'Directly from this TV': 'Directo desde esta TV',
    Connection: 'Conexión',
    'Active source': 'Lista activa',
    None: 'Ninguna',
    Network: 'Red',
    Offline: 'Sin conexión',
    Online: 'Conectada',
    'Saved data': 'Datos guardados',
    'App memory': 'Memoria de la app',
    'Not reported': 'No disponible',
    'Reading the TV service’s log…': 'Leyendo el registro…',
    'The TV service’s log could not be read. Refresh to try again.':
        'No se ha podido leer el registro del servicio.',
    About: 'Acerca de',
    'Version & device information': 'Versión y dispositivo',
    'About IPTVnator TV': 'Acerca de Zenit Play',
    'An open-source IPTV player for your playlists and portals.':
        'Zenit Play se basa en IPTVnator, un reproductor IPTV de código abierto.',
    'Project & source code': 'Proyecto y código fuente',
    license: 'licencia',
    'TV app version': 'Versión de la interfaz',
    'IPTVnator release': 'Versión de IPTVnator',
    Revision: 'Revisión',
    'Not available': 'No disponible',
    'Built · UTC': 'Compilado · UTC',
    'Application ID': 'ID de la app',
    Platform: 'Plataforma',
    'Browser engine': 'Motor del navegador',
    Viewport: 'Pantalla',
    'System language': 'Idioma del sistema',
    Application: 'Aplicación',
    'This device': 'Este dispositivo',
    'Web browser': /Tizen/.test(navigator.userAgent)
        ? 'Tele Samsung'
        : /Web0S/i.test(navigator.userAgent)
          ? 'Tele LG'
          : 'Android TV',
    English: 'Inglés',
    Deutsch: 'Alemán',
    Français: 'Francés',
    Español: 'Español',
    Italiano: 'Italiano',

    // Más textos
    'PICK UP WHERE YOU LEFT OFF': 'SIGUE DONDE LO DEJASTE',
    EPISODE: 'EPISODIO',
    '⋯ Episode options': '⋯ Opciones del episodio',
    'Episode options': 'Opciones del episodio',
    'Saved TV data': 'Datos guardados',
    'Checking…': 'Comprobando…',
    Connected: 'Conectado',
    'Connecting…': 'Conectando…',
    'Not checked': 'Sin comprobar',
    'Favorites stay on this TV.': 'Los favoritos se guardan en tu cuenta y los tienes en todos tus aparatos.',
    'Not synchronized': 'Sin sincronizar',
    'Retry saving favorite': 'Reintentar',
    'TV service': 'Servicio de la app',
    'Stored lists failed.': 'No se ha podido guardar la lista.',
    'The source changed.': 'Tu lista ha cambiado.',
    'Too little space for stored lists.': 'No hay espacio en la TV para guardar la lista.',
    'The provider closed.': 'El proveedor cortó la conexión.',
    'The request was cancelled.': 'Se ha cancelado.',
    'Stored lists were deleted.': 'Se han borrado las listas guardadas.',
    'Portal search is incomplete.': 'La búsqueda no se ha completado.',
    'Series lookup is incomplete.': 'No se ha encontrado la serie completa.',
    'Unsupported TV data version.': 'Datos guardados de otra versión.',
    'Local TV data could not be read.': 'No se han podido leer los datos de la TV.',
    'The save was refused.': 'No se ha podido guardar.',
    'The save was aborted.': 'Se ha cancelado el guardado.',
    'Load saved TV data before making changes.': 'Espera a que carguen los datos.',
    'Check the TV settings fields.': 'Revisa los ajustes.',
    'Enter a TMDB key on your phone or disable metadata.':
        'Escribe una clave de TMDB o desactiva la información.',
    'Close other IPTVnator TV windows to upgrade local storage.':
        'Cierra otras ventanas de la app para actualizar los datos.',
    'Stored lists are open in another window.': 'La lista está abierta en otra ventana.',
    'Library & sync': 'Biblioteca',
    // Avisos y errores frecuentes
    Dismiss: 'Cerrar',
    'Edit sources': 'Mi cuenta',
    'Try again': 'Reintentar',
    'Sources / Settings': 'Mi cuenta / Ajustes',
    Retry: 'Reintentar',
    'Retry connection': 'Reintentar conexión',
    'Waiting for the TV network.': 'Esperando a la red de la TV.',
    'Automatic retries stopped. Check your server or source, then retry.':
        'Se han parado los reintentos. Revisa la conexión y reinténtalo.',
    'This Xtream subscription has expired. Renew it with your provider, then retry.':
        'La suscripción ha caducado. Renuévala y vuelve a intentarlo.',
    'Your provider has disabled this Xtream account. Contact them to reactivate it, then retry.':
        'Tu cuenta está desactivada. Habla con quien te la dio.',
    'The provider did not accept this username and password. Check them in Sources, or ask your provider whether the account is active.':
        'El proveedor no acepta tu cuenta. Habla con quien te dio el acceso.',
    'The request failed. Check your source and this TV’s network, then retry.':
        'Ha fallado la conexión. Revisa la red de la TV y reinténtalo.',
    'The request failed. Check your source and backend, then retry.':
        'Ha fallado la conexión. Reinténtalo.',
    'This source could not be opened. Check its connection and retry.':
        'No se ha podido abrir tu lista. Revisa la conexión y reinténtalo.',
    'This title belongs to a source that is no longer available. Restore the source in Sources to watch it.':
        'Este título era de una lista que ya no está disponible.',
    'Provider request failed. Check the source and backend.':
        'Ha fallado la petición a tu lista.',
    'IPTVnator’s service on this TV did not start. Retry, restart the app, or add a home server in Settings.':
        'El servicio de la app no ha arrancado. Reinténtalo o reinicia la app.',
    'This TV is offline. Check its network connection, then retry.':
        'La TV no tiene conexión. Revísala y reinténtalo.',
    'The source did not return a valid catalog.':
        'Tu lista no ha devuelto un catálogo válido.',
    'This list is too large to load. If you use a home server, increase IPTVNATOR_MAX_PROVIDER_RESPONSE_MB on it and restart it, then retry.':
        'La lista es demasiado grande para cargarla en esta TV.',
    'Source was not saved. Free TV storage and retry.':
        'No se ha guardado. Libera espacio y reinténtalo.',
    'Retry saving source': 'Reintentar',
    'Saved TV data could not be read. Your data has not been replaced. Free storage if needed, then retry.':
        'No se han podido leer los datos guardados. Libera espacio y reinténtalo.',
    'Local TV storage could not be opened.':
        'No se ha podido abrir el almacenamiento de la TV.',
    'Local save failed. Free TV storage and retry; this change was not saved.':
        'No se ha guardado. Libera espacio en la TV y reinténtalo.',
    'Source selection was not saved.': 'No se ha guardado la lista elegida.',
    'Retry source selection': 'Reintentar',
    'Provider unavailable.': 'Lista no disponible.',
    'Episode unavailable': 'Episodio no disponible',
    'Parent unavailable': 'Serie no disponible',
    'Exact parent unavailable': 'Serie no disponible',
    'Movie has no playable file.': 'La película no tiene archivo reproducible.',
    'This movie has no complete stream ID and file extension or direct address.':
        'Esta película no tiene un archivo reproducible en tu lista.',
    Cancelled: 'Cancelado',
};

const DAY: Record<string, string> = { today: 'hoy', yesterday: 'ayer' };

/** "1 h 53 min" → segundos (para decir a qué hora acabas). */
function spanSeconds(span: string): number {
    if (/^</.test(span.trim())) return 30;
    const h = /(\d+)\s*h/.exec(span);
    const m = /(\d+)\s*min/.exec(span);
    return (h ? Number(h[1]) * 3600 : 0) + (m ? Number(m[1]) * 60 : 0);
}

/** " · acabas a las 22:47" si se empieza a ver ahora. */
function endsAt(span: string): string {
    const seconds = spanSeconds(span);
    if (!seconds) return '';
    const end = new Date(Date.now() + seconds * 1000);
    const hh = String(end.getHours()).padStart(2, '0');
    const mm = String(end.getMinutes()).padStart(2, '0');
    return ` · acabas a las ${hh}:${mm}`;
}

/** "11:10 PM" → "23:10" (si la TV está en inglés las horas llegan así). */
function clock(text: string): string {
    const m = /^(\d{1,2}):(\d{2})\s*([AP])\.?\s*M\.?$/i.exec(text.trim());
    if (!m) return text;
    let h = Number(m[1]) % 12;
    if (m[3].toUpperCase() === 'P') h += 12;
    return `${String(h).padStart(2, '0')}:${m[2]}`;
}

export const PATTERNS: [RegExp, string | ((...m: string[]) => string)][] = [
    [
        /^Last updated (.+?), (.+)$/,
        (_all, day, time) =>
            `Actualizada ${DAY[day] ?? `el ${day}`}, ${clock(time)}`,
    ],
    [/^Update failed: (.+)$/, (_all, why) => `No se pudo actualizar: ${why}`],
    [/^Season (\d+)$/, (_all, n) => `Temporada ${n}`],
    [/^SEASON (\d+) · EPISODE (\d+)$/, (_a, s, e) => `TEMPORADA ${s} · EPISODIO ${e}`],
    [/^Episode (\d+)$/, (_all, n) => `Episodio ${n}`],
    [/^Episode (\d+): (.+)$/, (_a, n, t) => `Episodio ${n}: ${t}`],
    [/^Films · (.+)$/, (_all, s) => `Películas · ${s}`],
    [/^Series · (.+)$/, (_all, s) => `Series · ${s}`],
    [/^On television · (.+)$/, (_all, s) => `En la tele · ${s}`],
    [/^Current · (.+)$/, (_all, s) => `Actual · ${s}`],
    [/^Category · (.+)$/, (_all, s) => `Categoría · ${s}`],
    [/^Playlist category: Category · (.+)$/, (_all, s) => `Categoría: ${s}`],
    [/^Genre: (.+)$/, (_all, s) => `Género: ${s}`],
    [/^Country: (.+)$/, (_all, s) => `País: ${s}`],
    [/^Year: (.+)$/, (_all, s) => `Año: ${s}`],
    [/^Scroll left: (.+)$/, (_all, s) => `Desplazar a la izquierda: ${s}`],
    [/^Scroll right: (.+)$/, (_all, s) => `Desplazar a la derecha: ${s}`],
    [/^Resume from (.+)$/, (_all, s) => `Continuar desde ${s}`],
    [/^Up next: (.+)$/, (_all, s) => `A continuación: ${s}`],
    [/^View filmography: (.+)$/, (_all, s) => `Ver filmografía: ${s}`],
    [/^Filter (.+)$/, (_all, s) => `Filtrar ${s}`],
    [
        /^Reconnecting in (\d+) seconds \((\d+)\/(\d+)\)…$/,
        (_a, s, n, t) => `Reconectando en ${s} segundos (${n}/${t})…`,
    ],
    [
        /^Playback did not start \((.+)\)\. Press Play to retry\..*$/,
        () => 'No se ha podido reproducir. Pulsa Reintentar.',
    ],
    [
        /^(.+) watched · (.+) left$/,
        (_a, w, l) => `${w} vistos · quedan ${l}${endsAt(l)}`,
    ],
    [/^(.+ (?:min|h)) watched$/, (_a, w) => `${w} vistos`],
    [/^(.+ (?:min|h)) left$/, (_a, l) => `Quedan ${l}${endsAt(l)}`],
    [/^Episode options · (.+)$/, (_a, rest) => `Opciones del episodio · ${rest}`],
    [/^(.+): viewing progress$/, (_a, t) => `${t}: progreso`],
    [/^Up next · (.+)$/, (_a, c) => `A continuación · ${c}`],
    [/^TMDB key is valid\.(.*)$/, (_a, r) => `La clave de TMDB es válida.${r}`],
    [
        /^TMDB settings saved on this TV\. Metadata is (.+)\.$/,
        (_a, st) => `Ajustes de TMDB guardados. Información ${st}.`,
    ],
    [/^(\d+)h (\d+)m left$/, (_a, h, m) => `Quedan ${h} h ${m} min`],
    [/^(.+) MB of (.+) MB$/, (_a, a, b) => `${a} MB de ${b} MB`],
    [/^Searching this portal for “$/, () => 'Buscando «'],
    [/^” is not available in this portal\.$/, () => '» no está en tu lista.'],
];
