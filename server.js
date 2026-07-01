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

const MODEL = process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2';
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

function buildPrompt({ category, style, userPrompt }) {
  const base = categoryText[category] || categoryText.virtual;
  const request = (userPrompt || 'Make it beautiful, modern and realistic.').trim();
  const stylePart = style && style !== 'custom' ? `Selected style: ${style}.` : '';

  return [
    base,
    stylePart,
    `User request: ${request}`,
    'Edit the provided real photo, do not generate a fantasy scene.',
    'Keep the original camera angle, perspective, room/house/yard geometry and realistic proportions.',
    'Make the result photorealistic, premium, natural, clean, suitable for real estate sale/rent presentation.',
    'Avoid cartoon look, unrealistic distortion, fake architecture, broken furniture, warped windows, unreadable text and excessive changes.'
  ].filter(Boolean).join('\n');
}

app.use(express.static('public'));

app.post('/api/generate', upload.single('image'), async (req, res) => {
  const startedAt = Date.now();
  const filePath = req.file?.path;

  try {
    if (!process.env.OPENAI_API_KEY) {
      return res.status(400).json({ error: 'OPENAI_API_KEY is missing in .env' });
    }

    if (!filePath) {
      return res.status(400).json({ error: 'Upload an image first' });
    }

    const category = req.body.category || 'virtual';
    const style = req.body.style || 'Modern';
    const quality = ['low', 'medium', 'high'].includes(req.body.quality) ? req.body.quality : 'low';
    const prompt = buildPrompt({ category, style, userPrompt: req.body.prompt });

    const result = await openai.images.edit({
      model: MODEL,
      image: await toFile(fs.createReadStream(filePath), req.file.originalname || 'input.png', {
        type: req.file.mimetype || 'image/png',
      }),
      prompt,
      size: '1024x1024',
      quality,
    });

    const b64 = result.data?.[0]?.b64_json;
    if (!b64) throw new Error('OpenAI returned no image data');

    res.json({
      model: MODEL,
      quality,
      size: '1024x1024',
      estimatedOutputCostUsd: OUTPUT_COST_1024[MODEL]?.[quality] ?? null,
      note: 'Estimate is output image only. Edit requests also include input image/text token cost.',
      enhancedPrompt: prompt,
      ms: Date.now() - startedAt,
      image: `data:image/png;base64,${b64}`,
    });
  } catch (error) {
    res.status(500).json({
      error: error?.message || 'Generation failed',
      code: error?.code,
      status: error?.status,
    });
  } finally {
    if (filePath) fs.unlink(filePath, () => {});
  }
});

app.listen(process.env.PORT || 3000, () => {
  console.log(`Prototype running: http://localhost:${process.env.PORT || 3000}`);
  console.log(`Model: ${MODEL}`);
});
