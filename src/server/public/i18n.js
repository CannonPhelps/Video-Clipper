// Shared between index.html (Clip Search dashboard) and watch.html (the
// clip player) — loaded as a plain <script> before app.js/watch.js since
// there's no bundler here to share an ES module between them. Also used by
// segLabel/segDescription for the AI-generated clip content itself.
//
// The language choice is per-viewer (localStorage, not a server setting) —
// different editors on the same shared library may each want their own, and
// switching it here re-translates the WHOLE page, not just clip labels.
const STRINGS = {
  en: {
    'app.title': 'Clip Search',
    'app.subtitle': 'Scan long recordings, auto-label moments, cut exactly what you need.',
    'search.placeholder': 'Search clips & moments — "car chase", "headshot"...',
    'upload.button': 'Upload',
    'analyzeAll.button': 'Analyze All',
    'analyzeAll.stop': 'Stop',
    'noClips.title': 'No video files found',
    'noClips.body': "This folder doesn't have any supported video files yet.",
    'loggedOut.title': 'Not logged in',
    'loggedOut.body': 'Log in to FileBrowser first, then come back to this page.',
    'loggedOut.openFb': 'Open FileBrowser',
    'footer.openFb': 'Open full file manager (FileBrowser) →',
    'admin.suffix': ' (admin)',
    'upload.onlyVideoTypes': 'Only .mp4 and .mov files can be uploaded. Skipping: {names}',
    'upload.startFailed': "Couldn't start upload: {message}",
    'upload.progress': 'Uploading {current} of {total}: {name}',
    'upload.itemFailed': 'Failed on {name}: {message}',
    'upload.doneWithFailures': 'Done — {failed} of {total} failed.',
    'upload.complete': 'Upload complete.',
    'analyze.queueFailed': "Couldn't queue analysis: {message}",
    'analyzeAll.alreadyDone': 'Every clip is already analyzed.',
    'analyzeAll.alreadyQueued': 'Every remaining clip is already queued or analyzing.',
    'analyzeAll.startFailed': "Couldn't start Analyze All: {message}",
    'card.analyze': 'Analyze',
    'card.analyzing': 'Analyzing',
    'card.queued': 'Queued',
    'analyzeAll.analyzing': 'Analyzing: {name}',
    'analyzeAll.segmentProgress': '(segment {current}/{total})',
    'analyzeAll.moreQueued': '— {n} more queued',
    'analyzeAll.queuedCount.one': '{n} clip queued...',
    'analyzeAll.queuedCount.other': '{n} clips queued...',
    'card.analyzedCount.one': '{n} clip',
    'card.analyzedCount.other': '{n} clips',
    'card.notAnalyzed': 'Not analyzed',
    'card.matchCount.one': '{n} match',
    'card.matchCount.other': '{n} matches',
    'card.matchedByName': 'Matched by file name — no specific moment found.',
    'card.noResults': 'No clips or moments match "{query}"',
    // watch.html / watch.js
    'watch.backToClips': '← Back to clips',
    'watch.copyFileName': 'Copy file name',
    'watch.openFileManager': 'Open in file manager',
    'watch.copyStart': 'Copy start',
    'watch.copyFileTime': 'Copy file + time',
    'watch.export': 'Export this clip',
    'watch.analyzeThisClip': 'Analyze this clip',
    'watch.searchPlaceholder': 'Search moments in this clip...',
    'watch.notAnalyzedYet': 'Not analyzed yet. Click "Analyze this clip" above.',
    'watch.noMomentsMatch': 'No moments match "{query}".',
    'watch.allClips.one': 'All {n} clip in this recording',
    'watch.allClips.other': 'All {n} clips in this recording',
    'watch.matchingClips': '{matched} of {total} clips matching "{query}"',
    'watch.copied': 'Copied!',
    'watch.renameFailed': "Couldn't rename: {message}",
    'watch.exporting': 'Exporting...',
    'watch.exportedDownload': 'Exported — download {name}',
    'watch.exportFailed': 'Export failed: {message}',
    'watch.detectingScenes': 'Detecting scenes and labeling with AI — this can take a minute...',
    'watch.queuedForAnalysis': 'Queued for analysis...',
    'watch.labelingSegment': 'Labeling segment {current} of {total}...',
    'watch.detectingScenesShort': 'Detecting scenes...',
    'watch.queuedPosition': 'Queued ({position} of {total} waiting)...',
    'watch.analyzeFailed': 'Failed: {message}',
    'watch.cancelled': 'Cancelled.',
    'watch.reloadFailed': "Analyzed, but couldn't reload segments: {message}",
    'watch.done.one': 'Done — {n} segment found.',
    'watch.done.other': 'Done — {n} segments found.',
    'watch.minutes': '{n} min',
    'watch.durationLong': '{time} long',
    'watch.timeRange': '{start} to {end} · {duration} long',
    'watch.selectionLabelPlaceholder': 'Clip name',
    'watch.exportSelection': 'Export selection',
    'watch.copyRangeLink': 'Copy link to this range',
    'watch.linkClipBanner': "You're viewing a shared clip range.",
    'watch.downloadLinkClip': 'Download selected clip from URL',
    'watch.rangeBuilder.title': 'Clip range',
    'watch.rangeBuilder.start': 'Start',
    'watch.rangeBuilder.end': 'End',
    'watch.rangeBuilder.useCurrent': 'Use current time',
    'watch.rangeBuilder.exportFile': 'Export to file',
    'watch.rangeBuilder.exportUrl': 'Copy as URL',
    'watch.clearSelection': 'Clear',
    'watch.selectionHint': 'Drag on the timeline to select a custom range to clip.',
    'watch.selectionTimeRange': '{start} to {end} · {duration} long',
    'watch.markMenu': 'Mark as menu (hide)',
    'watch.menuMarkFailed': "Couldn't mark: {message}",
    'watch.hiddenMenuCount.one': '{n} hidden menu segment',
    'watch.hiddenMenuCount.other': '{n} hidden menu segments',
    'watch.unhide': 'Unhide',
    'watch.menuLabel': 'Menu (hidden)',
    'watch.hide': 'Hide',
    'watch.autoHideMenus': 'Auto-hide menus',
  },
  pt: {
    'app.title': 'Busca de Clipes',
    'app.subtitle': 'Analise gravações longas, rotule momentos automaticamente e corte exatamente o que você precisa.',
    'search.placeholder': 'Buscar clipes e momentos — "perseguição de carro", "tiro na cabeça"...',
    'upload.button': 'Enviar',
    'analyzeAll.button': 'Analisar Tudo',
    'analyzeAll.stop': 'Parar',
    'noClips.title': 'Nenhum arquivo de vídeo encontrado',
    'noClips.body': 'Esta pasta ainda não tem nenhum arquivo de vídeo compatível.',
    'loggedOut.title': 'Não conectado',
    'loggedOut.body': 'Faça login no FileBrowser primeiro e depois volte para esta página.',
    'loggedOut.openFb': 'Abrir FileBrowser',
    'footer.openFb': 'Abrir gerenciador de arquivos completo (FileBrowser) →',
    'admin.suffix': ' (admin)',
    'upload.onlyVideoTypes': 'Somente arquivos .mp4 e .mov podem ser enviados. Ignorando: {names}',
    'upload.startFailed': 'Não foi possível iniciar o envio: {message}',
    'upload.progress': 'Enviando {current} de {total}: {name}',
    'upload.itemFailed': 'Falhou em {name}: {message}',
    'upload.doneWithFailures': 'Concluído — {failed} de {total} falharam.',
    'upload.complete': 'Envio concluído.',
    'analyze.queueFailed': 'Não foi possível enfileirar a análise: {message}',
    'analyzeAll.alreadyDone': 'Todos os clipes já foram analisados.',
    'analyzeAll.alreadyQueued': 'Todos os clipes restantes já estão na fila ou sendo analisados.',
    'analyzeAll.startFailed': 'Não foi possível iniciar Analisar Tudo: {message}',
    'card.analyze': 'Analisar',
    'card.analyzing': 'Analisando',
    'card.queued': 'Na fila',
    'analyzeAll.analyzing': 'Analisando: {name}',
    'analyzeAll.segmentProgress': '(segmento {current}/{total})',
    'analyzeAll.moreQueued': '— mais {n} na fila',
    'analyzeAll.queuedCount.one': '{n} clipe na fila...',
    'analyzeAll.queuedCount.other': '{n} clipes na fila...',
    'card.analyzedCount.one': '{n} clipe',
    'card.analyzedCount.other': '{n} clipes',
    'card.notAnalyzed': 'Não analisado',
    'card.matchCount.one': '{n} correspondência',
    'card.matchCount.other': '{n} correspondências',
    'card.matchedByName': 'Encontrado pelo nome do arquivo — nenhum momento específico encontrado.',
    'card.noResults': 'Nenhum clipe ou momento corresponde a "{query}"',
    'watch.backToClips': '← Voltar aos clipes',
    'watch.copyFileName': 'Copiar nome do arquivo',
    'watch.openFileManager': 'Abrir no gerenciador de arquivos',
    'watch.copyStart': 'Copiar início',
    'watch.copyFileTime': 'Copiar arquivo + tempo',
    'watch.export': 'Exportar este clipe',
    'watch.analyzeThisClip': 'Analisar este clipe',
    'watch.searchPlaceholder': 'Buscar momentos neste clipe...',
    'watch.notAnalyzedYet': 'Ainda não analisado. Clique em "Analisar este clipe" acima.',
    'watch.noMomentsMatch': 'Nenhum momento corresponde a "{query}".',
    'watch.allClips.one': 'Todos os {n} clipe desta gravação',
    'watch.allClips.other': 'Todos os {n} clipes desta gravação',
    'watch.matchingClips': '{matched} de {total} clipes correspondendo a "{query}"',
    'watch.copied': 'Copiado!',
    'watch.renameFailed': 'Não foi possível renomear: {message}',
    'watch.exporting': 'Exportando...',
    'watch.exportedDownload': 'Exportado — baixar {name}',
    'watch.exportFailed': 'Falha na exportação: {message}',
    'watch.detectingScenes': 'Detectando cenas e rotulando com IA — isso pode levar um minuto...',
    'watch.queuedForAnalysis': 'Na fila para análise...',
    'watch.labelingSegment': 'Rotulando segmento {current} de {total}...',
    'watch.detectingScenesShort': 'Detectando cenas...',
    'watch.queuedPosition': 'Na fila ({position} de {total} aguardando)...',
    'watch.analyzeFailed': 'Falhou: {message}',
    'watch.cancelled': 'Cancelado.',
    'watch.reloadFailed': 'Analisado, mas não foi possível recarregar os segmentos: {message}',
    'watch.done.one': 'Concluído — {n} segmento encontrado.',
    'watch.done.other': 'Concluído — {n} segmentos encontrados.',
    'watch.minutes': '{n} min',
    'watch.durationLong': '{time} de duração',
    'watch.timeRange': '{start} até {end} · {duration} de duração',
    'watch.selectionLabelPlaceholder': 'Nome do clipe',
    'watch.exportSelection': 'Exportar seleção',
    'watch.copyRangeLink': 'Copiar link deste trecho',
    'watch.linkClipBanner': 'Você está vendo um trecho compartilhado.',
    'watch.downloadLinkClip': 'Baixar trecho selecionado do link',
    'watch.rangeBuilder.title': 'Trecho do clipe',
    'watch.rangeBuilder.start': 'Início',
    'watch.rangeBuilder.end': 'Fim',
    'watch.rangeBuilder.useCurrent': 'Usar tempo atual',
    'watch.rangeBuilder.exportFile': 'Exportar para arquivo',
    'watch.rangeBuilder.exportUrl': 'Copiar como URL',
    'watch.clearSelection': 'Limpar',
    'watch.selectionHint': 'Arraste na linha do tempo para selecionar um intervalo personalizado para cortar.',
    'watch.selectionTimeRange': '{start} até {end} · {duration} de duração',
    'watch.markMenu': 'Marcar como menu (ocultar)',
    'watch.menuMarkFailed': 'Não foi possível marcar: {message}',
    'watch.hiddenMenuCount.one': '{n} segmento de menu oculto',
    'watch.hiddenMenuCount.other': '{n} segmentos de menu ocultos',
    'watch.unhide': 'Mostrar',
    'watch.menuLabel': 'Menu (oculto)',
    'watch.hide': 'Ocultar',
    'watch.autoHideMenus': 'Ocultar menus automaticamente',
  },
};

// A Portuguese-speaking viewer should never actually need to find and use
// the language picker on their first visit — if the browser/OS is already
// set to Portuguese and they haven't chosen a language here before, default
// to it automatically. The picker still exists for anyone that guess is
// wrong for (e.g. a shared/public machine, or they just prefer English).
function detectBrowserLanguage() {
  const langs = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language || ''];
  return langs.some((l) => String(l).toLowerCase().startsWith('pt')) ? 'pt' : 'en';
}
function getLanguage() {
  try {
    const stored = localStorage.getItem('clipLang');
    if (stored) return stored;
  } catch (e) { /* private window etc — fall through to detection, just won't persist */ }
  return detectBrowserLanguage();
}
function setLanguage(lang) {
  try { localStorage.setItem('clipLang', lang); } catch (e) { /* private window etc — just won't persist */ }
}

// Naive {token} interpolation — fine for this scale of dictionary.
function t(key, vars) {
  const dict = STRINGS[getLanguage()] || STRINGS.en;
  let str = dict[key] !== undefined ? dict[key] : (STRINGS.en[key] !== undefined ? STRINGS.en[key] : key);
  if (vars) {
    for (const k of Object.keys(vars)) {
      str = str.split(`{${k}}`).join(String(vars[k]));
    }
  }
  return str;
}

// Plural-aware lookup — picks "<key>.one" for n===1, "<key>.other" otherwise.
// A plain string-suffix trick (singular + "s") doesn't work across English
// and Portuguese (e.g. "match"→"matches" vs "correspondência"→
// "correspondências"), so every pluralized string in the dictionary is two
// full keys instead of one template with a {plural} token.
function tn(key, n, vars) {
  return t(`${key}.${n === 1 ? 'one' : 'other'}`, { n, ...vars });
}

// Applies every data-i18n / data-i18n-placeholder annotated element's text.
// Call once on load and again whenever the language changes.
function applyStaticI18n(root) {
  (root || document).querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.getAttribute('data-i18n'));
  });
  (root || document).querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', t(el.getAttribute('data-i18n-placeholder')));
  });
}

function segLabel(seg) {
  return (getLanguage() === 'pt' && seg.labelPt) ? seg.labelPt : seg.label;
}
function segDescription(seg) {
  return (getLanguage() === 'pt' && seg.descriptionPt) ? seg.descriptionPt : seg.description;
}
