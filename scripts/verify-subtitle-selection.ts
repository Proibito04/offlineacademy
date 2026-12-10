import assert from 'node:assert/strict'
import { reconcileSubtitleSelection } from '../lib/subtitle-selection'

const english = { src: '/api/files/lesson.en.vtt', srcLang: 'en', default: true }
const french = { src: '/api/files/lesson.fr.vtt', srcLang: 'fr' }
const generated = { src: '/api/lesson/one/transcript/subtitles.vtt?v=123', srcLang: 'en' }
const regenerated = { ...generated, src: '/api/lesson/one/transcript/subtitles.vtt?v=456' }

assert.equal(reconcileSubtitleSelection('off', [english], [english, generated]), 'off', 'adding generated captions must preserve Off')
assert.equal(reconcileSubtitleSelection(1, [english, french], [english, french, generated]), 1, 'adding generated captions must preserve the chosen imported language')
assert.equal(reconcileSubtitleSelection(1, [english, french], [french, english]), 0, 'reordering must preserve the selected source')
assert.equal(reconcileSubtitleSelection(1, [english, generated], [english, regenerated]), 1, 'refreshing generated caption content must preserve selection')
assert.equal(reconcileSubtitleSelection('off', [english, generated], [english, regenerated]), 'off', 'regeneration must preserve Off')
assert.equal(reconcileSubtitleSelection(0, [generated], [{ ...regenerated, srcLang: 'fr' }]), 'off', 'a different language must not silently replace the chosen language')
assert.equal(reconcileSubtitleSelection(0, [generated], [{ ...regenerated, src: '/api/lesson/two/transcript/subtitles.vtt?v=456' }]), 'off', 'a different lesson must not match by generated URL shape')
assert.equal(reconcileSubtitleSelection(0, [english], []), 'off', 'removing a chosen track must turn captions off')
assert.equal(reconcileSubtitleSelection('off', [french], [english, french], true), 0, 'a different media source must use its own default')
assert.equal(reconcileSubtitleSelection(0, [english], [french], true), 'off', 'new media without a default must start with captions off')
console.log('Subtitle selection checks passed: imported tracks, Off, regeneration, ordering, removal, and new media.')
