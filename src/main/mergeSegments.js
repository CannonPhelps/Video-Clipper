// Scene detection cuts on visual changes alone, with no sense of whether two
// back-to-back cuts are actually the "same moment" — a continuous chase or
// shootout can get sliced into dozens of few-second segments that the AI
// then labels almost identically ("Woman hiding in warehouse" ->
// "Woman sneaking in garage" -> ...). This merges adjacent segments whose
// labels are similar enough that they're clearly the same ongoing moment,
// so the clip list ends up with fewer, more meaningful-sized entries instead
// of a wall of near-duplicate slivers.

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'in', 'on', 'at', 'of', 'with', 'is', 'are',
  'to', 'from', 'his', 'her', 'their', 'into', 'through', 'near', 'by', 'as',
  'while', 'then', 'before', 'after', 'it', 'its', 'for', 'be', 'being',
]);

function wordSet(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/gi, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w))
  );
}

function similarity(a, b) {
  const wa = wordSet(a);
  const wb = wordSet(b);
  if (!wa.size || !wb.size) return 0;
  let intersect = 0;
  for (const w of wa) if (wb.has(w)) intersect++;
  const union = wa.size + wb.size - intersect;
  return union ? intersect / union : 0;
}

// similarityThreshold: fraction of overlapping keywords (Jaccard similarity
// over each label's non-stopwords) needed to treat two adjacent segments as
// the same moment. Keyword overlap alone under-merges, though — "hiding in
// a warehouse" and "sneaking through a garage" read as the same continuous
// moment to a person but share almost no words — so minSegmentDuration also
// folds in any segment too short to be a clip on its own, regardless of
// wording. maxMergedDuration is a safety cap so neither rule can collapse
// the whole recording into one giant segment.
function mergeSimilarSegments(segments, { similarityThreshold = 0.4, minSegmentDuration = 4, maxMergedDuration = 120 } = {}) {
  if (!segments || segments.length < 2) return segments || [];

  const merged = [{ ...segments[0] }];
  for (let i = 1; i < segments.length; i++) {
    const seg = segments[i];
    const prev = merged[merged.length - 1];
    const sim = similarity(prev.label, seg.label);
    const segDuration = seg.end - seg.start;
    const combinedDuration = seg.end - prev.start;
    const shouldMerge = (sim >= similarityThreshold || segDuration < minSegmentDuration) && combinedDuration <= maxMergedDuration;
    if (shouldMerge) {
      prev.end = seg.end; // extend the run — keep prev's label/description, it's the earliest and still applies
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

module.exports = { mergeSimilarSegments };
