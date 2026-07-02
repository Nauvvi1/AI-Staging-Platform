import '@dotenvx/dotenvx/config';
import express from 'express';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import OpenAI, { toFile } from 'openai';

const app = express();
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const upload = multer({
  dest: 'uploads/',
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) return cb(new Error('Only images are allowed'));
    cb(null, true);
  },
});

const IMAGE_MODEL = process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2';
const TEXT_MODEL = process.env.OPENAI_TEXT_MODEL || 'gpt-5.4-mini';
const SIZE = process.env.OPENAI_IMAGE_SIZE || '1024x1024';

// Official output estimates for 1024x1024 from OpenAI docs.
// Total edit cost is higher because input image/text tokens are also billed.
const OUTPUT_COST_1024 = {
  'gpt-image-2': { low: 0.006, medium: 0.053, high: 0.211 },
  'gpt-image-1.5': { low: 0.009, medium: 0.034, high: 0.133 },
  'gpt-image-1': { low: 0.011, medium: 0.042, high: 0.167 },
  'gpt-image-1-mini': { low: 0.005, medium: 0.011, high: 0.036 },
};

const categoryText = {
  virtual: 'AI Virtual Staging: interior room staging with realistic furniture, decor, lighting and real estate listing quality.',
  plant: 'AI Plant Staging: landscaping, garden, lawn, plants, outdoor greenery and yard improvement.',
  exterior: 'AI Exterior Staging: house facade, roof, windows, entry area and exterior renovation concept.',
};

function arr(value) {
  if (!value) return [];
  return Array.isArray(value) ? value.filter(Boolean) : [value].filter(Boolean);
}

function bool(value) {
  return value === 'on' || value === 'true' || value === '1';
}

function money(value) {
  return Number(value || 0).toFixed(4);
}

function getOptions(body, referenceCount = 0) {
  const multiVariants = bool(body.multiVariants);
  const productLinks = arr(body.productLinks).map((url, i) => ({
    url: String(url).trim(),
    note: String(arr(body.productNotes)[i] || '').trim(),
  })).filter(p => p.url || p.note);

  return {
    implementationPlan: bool(body.implementationPlan),
    shoppingList: bool(body.shoppingList),
    productLinksEnabled: bool(body.productLinksEnabled),
    referenceImagesEnabled: bool(body.referenceImagesEnabled),
    promptBuilderEnabled: bool(body.promptBuilderEnabled),
    doNotChangeEnabled: bool(body.doNotChangeEnabled),
    targetAreaEnabled: bool(body.targetAreaEnabled),
    beforeAfter: bool(body.beforeAfter),
    multiVariants,
    explanation: bool(body.explanation),
    budgetEnabled: bool(body.budgetEnabled),
    feasibility: bool(body.feasibility),
    city: String(body.city || '').trim(),
    budget: String(body.budget || '').trim(),
    mood: String(body.mood || '').trim(),
    colors: String(body.colors || '').trim(),
    materials: String(body.materials || '').trim(),
    doNotChange: String(body.doNotChange || '').trim(),
    targetArea: String(body.targetArea || '').trim(),
    productLinks,
    referenceCount,
    variants: multiVariants ? 3 : 1,
  };
}

function estimateCost({ model, quality, options, prompt = '' }) {
  const outputOne = OUTPUT_COST_1024[model]?.[quality] ?? null;
  const output = outputOne == null ? null : outputOne * options.variants;

  // Rough prototype-only estimate. Exact input image tokens are not known before API billing.
  const imagesInEdit = 1 + (options.referenceImagesEnabled ? options.referenceCount : 0);
  const approxInputImage = imagesInEdit * 0.02; // deliberately rough, for comparison only
  const approxInputText = Math.ceil(prompt.length / 4) * 0.000005; // gpt-image-2 text input ~$5 / 1M tokens
  const analysisRequested = options.implementationPlan || options.shoppingList || options.explanation || options.budgetEnabled || options.feasibility;
  const approxTextAnalysis = analysisRequested ? 0.01 : 0;

  const total = output == null ? null : output + approxInputImage + approxInputText + approxTextAnalysis;

  return {
    outputOneUsd: outputOne,
    outputTotalUsd: output,
    approxInputImageUsd: approxInputImage,
    approxInputTextUsd: approxInputText,
    approxTextAnalysisUsd: approxTextAnalysis,
    approxTotalUsd: total,
    note: 'Это приблизительная оценка для сравнения режимов. Точный расход смотри в OpenAI Usage после запроса.',
  };
}

function buildPrompt({ category, style, userPrompt, options }) {
  const base = categoryText[category] || categoryText.virtual;
  const request = (userPrompt || 'Make it beautiful, modern and realistic.').trim();
  const stylePart = style && style !== 'custom' ? `Selected style: ${style}.` : '';

  const promptBuilder = options.promptBuilderEnabled ? [
    options.mood ? `Desired mood: ${options.mood}.` : '',
    options.colors ? `Preferred colors: ${options.colors}.` : '',
    options.materials ? `Preferred materials: ${options.materials}.` : '',
  ].filter(Boolean).join('\n') : '';

  const targetArea = options.targetAreaEnabled && options.targetArea
    ? `Change only this area/zone unless absolutely necessary: ${options.targetArea}.`
    : '';

  const doNotChange = options.doNotChangeEnabled && options.doNotChange
    ? `Do not change these elements: ${options.doNotChange}. Preserve them as much as possible.`
    : '';

  const budget = options.budgetEnabled && options.budget
    ? `Try to keep the design concept realistic for this budget: ${options.budget}.`
    : '';

  const productLinks = options.productLinksEnabled && options.productLinks.length
    ? 'Product links/descriptions provided by user. Use these items as strict references where possible:\n' +
      options.productLinks.map((p, i) => `${i + 1}. ${p.note || 'item'} — ${p.url || 'no url'}`).join('\n')
    : '';

  const references = options.referenceImagesEnabled && options.referenceCount
    ? `The user attached ${options.referenceCount} reference/product image(s). Use them as strict visual references. Place these exact or very similar items in the scene where appropriate.`
    : '';

  return [
    base,
    stylePart,
    promptBuilder,
    `User request: ${request}`,
    targetArea,
    doNotChange,
    budget,
    productLinks,
    references,
    'Edit the provided real photo, do not generate a fantasy scene.',
    'Follow the user requirements as literally as possible. Do not invent a completely different style if the user specified objects, zones, colors or references.',
    'Keep the original camera angle, perspective, room/house/yard geometry and realistic proportions.',
    'Make the result photorealistic, premium, natural, clean, suitable for real estate sale/rent presentation.',
    'Avoid cartoon look, unrealistic distortion, fake architecture, broken furniture, warped windows, unreadable text and excessive changes.'
  ].filter(Boolean).join('\n');
}

function buildAnalysisPrompt({ category, style, prompt, options, estimate }) {
  const tasks = [];
  if (options.implementationPlan) tasks.push('Write a practical implementation plan: what exactly should be changed in the real room/yard/house to get this result.');
  if (options.shoppingList) tasks.push(`Create a shopping/materials list. ${options.city ? `User city/location: ${options.city}. Suggest what to search for locally and mention likely store categories. Do not invent exact availability.` : 'No city was provided, so give generic search terms.'}`);
  if (options.explanation) tasks.push('Explain why this design works and why these changes were chosen.');
  if (options.budgetEnabled) tasks.push(`Check the concept against the budget: ${options.budget || 'not specified'}. Mention what to simplify if the budget is too low.`);
  if (options.feasibility) tasks.push('Estimate feasibility: easy/medium/hard, likely work types, rough timing, and risks.');

  return [
    'You are an AI assistant for real estate staging, renovation, landscaping and exterior redesign.',
    'Compare the original image with the generated result and answer in Russian.',
    `Category: ${category}. Style: ${style}.`,
    `Internal image prompt used:\n${prompt}`,
    `Approximate API cost estimate: $${estimate.approxTotalUsd == null ? 'unknown' : money(estimate.approxTotalUsd)}.`,
    options.productLinks.length ? `User product links/descriptions:\n${options.productLinks.map((p, i) => `${i + 1}. ${p.note || 'item'} — ${p.url || 'no url'}`).join('\n')}` : '',
    'Requested output sections:',
    tasks.map((t, i) => `${i + 1}. ${t}`).join('\n'),
    'Keep the answer compact and practical. No marketing text.'
  ].filter(Boolean).join('\n\n');
}

async function imageToOpenAIFile(file) {
  return toFile(fs.createReadStream(file.path), file.originalname || 'input.png', {
    type: file.mimetype || 'image/png',
  });
}

function dataUrlFromFile(file) {
  const b64 = fs.readFileSync(file.path).toString('base64');
  return `data:${file.mimetype || 'image/png'};base64,${b64}`;
}

app.use(express.static('public'));

app.post('/api/estimate', express.json(), (req, res) => {
  const quality = ['low', 'medium', 'high'].includes(req.body.quality) ? req.body.quality : 'low';
  const options = getOptions(req.body, Number(req.body.referenceCount || 0));
  const prompt = buildPrompt({
    category: req.body.category || 'virtual',
    style: req.body.style || 'Modern',
    userPrompt: req.body.prompt,
    options,
  });

  res.json({
    model: IMAGE_MODEL,
    textModel: TEXT_MODEL,
    quality,
    size: SIZE,
    options,
    estimate: estimateCost({ model: IMAGE_MODEL, quality, options, prompt }),
    enhancedPrompt: prompt,
  });
});

app.post('/api/generate', upload.fields([
  { name: 'image', maxCount: 1 },
  { name: 'referenceImages', maxCount: 5 },
]), async (req, res) => {
  const startedAt = Date.now();
  const mainFile = req.files?.image?.[0];
  const referenceFiles = req.files?.referenceImages || [];
  const allFiles = [mainFile, ...referenceFiles].filter(Boolean);

  try {
    if (!process.env.OPENAI_API_KEY) {
      return res.status(400).json({ error: 'OPENAI_API_KEY is missing in .env' });
    }

    if (!mainFile) {
      return res.status(400).json({ error: 'Upload an image first' });
    }

    const category = req.body.category || 'virtual';
    const style = req.body.style || 'Modern';
    const quality = ['low', 'medium', 'high'].includes(req.body.quality) ? req.body.quality : 'low';
    const options = getOptions(req.body, referenceFiles.length);
    const prompt = buildPrompt({ category, style, userPrompt: req.body.prompt, options });
    const estimate = estimateCost({ model: IMAGE_MODEL, quality, options, prompt });

    const inputFiles = [mainFile];
    if (options.referenceImagesEnabled) inputFiles.push(...referenceFiles);

    const openAIImages = await Promise.all(inputFiles.map(imageToOpenAIFile));
    const images = [];

    for (let i = 0; i < options.variants; i++) {
      const result = await openai.images.edit({
        model: IMAGE_MODEL,
        image: openAIImages,
        prompt: options.variants > 1 ? `${prompt}\nVariant ${i + 1}: create a distinct but still realistic option.` : prompt,
        size: SIZE,
        quality,
      });

      const b64 = result.data?.[0]?.b64_json;
      if (!b64) throw new Error('OpenAI returned no image data');
      images.push(`data:image/png;base64,${b64}`);
    }

    let analysis = '';
    const analysisRequested = options.implementationPlan || options.shoppingList || options.explanation || options.budgetEnabled || options.feasibility;

    if (analysisRequested) {
      try {
        const originalUrl = dataUrlFromFile(mainFile);
        const analysisPrompt = buildAnalysisPrompt({ category, style, prompt, options, estimate });
        const response = await openai.responses.create({
          model: TEXT_MODEL,
          input: [{
            role: 'user',
            content: [
              { type: 'input_text', text: analysisPrompt },
              { type: 'input_image', image_url: originalUrl },
              { type: 'input_image', image_url: images[0] },
            ],
          }],
        });
        analysis = response.output_text || '';
      } catch (err) {
        analysis = `Не удалось получить текстовый анализ: ${err?.message || err}`;
      }
    }

    res.json({
      model: IMAGE_MODEL,
      textModel: TEXT_MODEL,
      quality,
      size: SIZE,
      estimate,
      enhancedPrompt: prompt,
      analysis,
      ms: Date.now() - startedAt,
      images,
      originalPreview: options.beforeAfter ? dataUrlFromFile(mainFile) : null,
    });
  } catch (error) {
    res.status(500).json({
      error: error?.message || 'Generation failed',
      code: error?.code,
      status: error?.status,
    });
  } finally {
    allFiles.forEach(file => fs.unlink(file.path, () => {}));
  }
});

app.listen(process.env.PORT || 3000, () => {
  console.log(`Prototype running: http://localhost:${process.env.PORT || 3000}`);
  console.log(`Image model: ${IMAGE_MODEL}`);
  console.log(`Text model: ${TEXT_MODEL}`);
});
