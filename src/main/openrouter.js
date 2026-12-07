const fs = require('fs');

async function labelSegment(apiKey, model, framePaths) {
  const imageContents = framePaths.map((p) => {
    const b64 = fs.readFileSync(p).toString('base64');
    return {
      type: 'image_url',
      image_url: { url: `data:image/jpeg;base64,${b64}` },
    };
  });

  const body = {
    model,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text:
              'These are sampled frames from one continuous shot in GTA 6 gameplay footage, in time order. ' +
              'The only playable characters are Jason and Lucia — if a playable character is visible or being controlled, ' +
              'name them specifically as Jason or Lucia rather than a generic description like "a man" or "a woman"; ' +
              'only describe someone generically if they are clearly an NPC, not one of the two playable characters. ' +
              'Describe concisely what is happening (action, location, characters if identifiable). ' +
              'Respond with ONLY a short JSON object with the label and description written in BOTH English and Portuguese: ' +
              '{"label": "3-6 word title in English", "description": "one sentence in English", ' +
              '"label_pt": "3-6 word title in Portuguese", "description_pt": "one sentence in Portuguese"}. ' +
              'No markdown, no extra text.',
          },
          ...imageContents,
        ],
      },
    ],
  };

  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`OpenRouter error ${res.status}: ${text.slice(0, 500)}`);
  }

  const json = await res.json();
  const content = json.choices?.[0]?.message?.content ?? '';

  try {
    const match = content.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : content);
    return {
      label: String(parsed.label || 'Unlabeled clip').slice(0, 80),
      description: String(parsed.description || ''),
      labelPt: String(parsed.label_pt || '').slice(0, 80),
      descriptionPt: String(parsed.description_pt || ''),
    };
  } catch (e) {
    return { label: 'Unlabeled clip', description: content.slice(0, 200), labelPt: '', descriptionPt: '' };
  }
}

// A single request covering a whole clip's segments doesn't scale — a clip
// with 1000+ segments would need a response with 1000+ translated entries,
// which blows past most models' output token limits, truncates mid-JSON,
// and fails JSON.parse for the ENTIRE clip (losing segments the model had
// already translated correctly before running out of room). Chunking keeps
// each request's expected output small and lets later chunks still succeed
// even if one chunk fails.
const TRANSLATE_CHUNK_SIZE = 40;

async function translateSegmentsChunk(apiKey, model, chunkItems) {
  const body = {
    model,
    messages: [
      {
        role: 'user',
        content:
          'Translate each "label" and "description" below into Portuguese. ' +
          'These are titles/descriptions for clips of GTA 6 gameplay footage featuring playable characters Jason and Lucia — keep those names as-is, do not translate them. ' +
          'Respond with ONLY a JSON array, same length and order as the input, of objects: {"i": <index>, "label_pt": "...", "description_pt": "..."}. No markdown, no extra text.\n\n' +
          JSON.stringify(chunkItems),
      },
    ],
  };

  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`OpenRouter error ${res.status}: ${text.slice(0, 500)}`);
  }

  const json = await res.json();
  const content = json.choices?.[0]?.message?.content ?? '';

  const match = content.match(/\[[\s\S]*\]/);
  return JSON.parse(match ? match[0] : content);
}

// Translates a whole clip's segments in batches of TRANSLATE_CHUNK_SIZE.
// A failed chunk is logged and skipped rather than aborting the rest — those
// segments simply stay without labelPt and get picked up by a later retry
// (the caller's "needs translation" check is per-segment, not per-clip).
// onProgress(result-so-far) lets the caller persist after every chunk so a
// crash/stop midway doesn't lose chunks that already succeeded.
async function translateSegments(apiKey, model, segments, onProgress) {
  const result = segments.map((s) => ({ ...s }));

  for (let start = 0; start < segments.length; start += TRANSLATE_CHUNK_SIZE) {
    const chunkIndices = [];
    const chunkItems = [];
    for (let i = start; i < Math.min(start + TRANSLATE_CHUNK_SIZE, segments.length); i++) {
      chunkIndices.push(i);
      chunkItems.push({ i, label: segments[i].label || '', description: segments[i].description || '' });
    }

    try {
      const parsed = await translateSegmentsChunk(apiKey, model, chunkItems);
      for (const entry of parsed) {
        const idx = entry.i;
        if (result[idx]) {
          result[idx].labelPt = String(entry.label_pt || '').slice(0, 80);
          result[idx].descriptionPt = String(entry.description_pt || '');
        }
      }
    } catch (e) {
      console.error(`[translate] chunk ${start}-${start + chunkItems.length - 1} failed:`, e);
    }

    if (onProgress) onProgress(result);
  }

  return result;
}

// One LLM call maps every transcript beat to the best-fit catalog entry
// index (or null). catalogEntries is [{label, description}], in the same
// order as the pool the caller will resolve indices against. A single
// batched call keeps this cheap for an MVP instead of a per-beat embedding
// search — fine up to a few hundred catalog entries; beyond that the prompt
// outgrows the model's context and this would need to move to embeddings.
async function matchBeatsToSegments(apiKey, model, beats, catalogEntries) {
  const catalog = catalogEntries.map((s, i) => `${i}: ${s.label} - ${s.description}`.slice(0, 200)).join('\n');
  const beatList = beats.map((b, i) => `${i}: ${b}`).join('\n');

  const body = {
    model,
    messages: [{
      role: 'user',
      content:
        'You are picking footage clips to match lines of a transcript/script for a video edit.\n' +
        'Below is a catalog of available clips (index: label - description), followed by the script beats (index: text).\n' +
        'For each beat, pick the single best-matching clip index from the catalog. A clip may be reused for at most one beat each; prefer leaving a beat unmatched (null) over a poor match.\n' +
        'Respond with ONLY a JSON array of length ' + beats.length + ', where element i is the chosen catalog index (number) or null for beat i. No markdown, no extra text.\n\n' +
        '--- CLIP CATALOG ---\n' + catalog + '\n\n' +
        '--- SCRIPT BEATS ---\n' + beatList,
    }],
  };

  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`OpenRouter error ${res.status}: ${(await res.text()).slice(0, 500)}`);

  const json = await res.json();
  const content = json.choices?.[0]?.message?.content ?? '[]';
  const match = content.match(/\[[\s\S]*\]/);
  const picks = JSON.parse(match ? match[0] : content);

  const used = new Set();
  return picks.map((idx) => {
    if (idx === null || idx === undefined || used.has(idx) || !catalogEntries[idx]) return null;
    used.add(idx);
    return idx;
  });
}

module.exports = { labelSegment, translateSegments, matchBeatsToSegments };
