import { layerName } from '../../state/store.js';
import { t } from '../../i18n/index.js';

// A layer's name on screen: the user's own name for it, or the default in the interface language.
// Agents and plugins read layerName(), which stays the same in every language.
const LANES = { video: 'timeline.main', overlay: 'timeline.overlay', text: 'tts.text', audio: 'edit-plan-card.audio', effect: 'library.effects' };
export const layerLabel = (project, track, layer) => project.layerNames?.[track]?.[layer]
  || (LANES[track] ? t('timeline.layer_label', { lane: t(LANES[track]), number: layer + 1 }) : layerName(project, track, layer));
