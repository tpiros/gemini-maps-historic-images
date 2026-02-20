import { GoogleGenAI } from '@google/genai';
import fs from 'node:fs';
import readline from 'node:readline';

const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['PASS', 'FAIL'] },
    issues: { type: 'array', items: { type: 'string' } },
    corrections: { type: 'array', items: { type: 'string' } },
  },
  required: ['verdict', 'issues', 'corrections'],
};

async function promptUser(question) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function getEraStyle(year) {
  if (year < 1826) {
    return 'Photorealistic reconstruction, as if captured by a modern camera transported back in time. Natural lighting, sharp detail.';
  } else if (year < 1900) {
    return 'Early photography aesthetic. Sepia-toned, visible grain, soft focus. Shot on a large format bellows camera with a brass lens.';
  } else if (year < 1950) {
    return 'Black and white film photography. Moderate grain, rich tonal range. Shot on a Speed Graphic 4x5 press camera.';
  } else if (year < 1970) {
    return 'Early color film. Slightly desaturated, warm cast, soft grain. Shot on a Leica M3 with Kodachrome film.';
  } else {
    return 'Modern color photography. Natural colors, fine grain, sharp detail. Shot on a professional 35mm SLR.';
  }
}

async function generateAccurateImage(userQuery, year) {
  try {
    const scoutResponse = await client.models.generateContent({
      model: 'gemini-2.5-pro',
      contents: `Use Google Maps to find the exact entity for: "${userQuery}".
                 Return a prompt for an image generator that includes:
                 1. The official place name found on Maps.
                 2. The specific city/country from the address.
                 3. A visual description based on your internal knowledge of this specific place.`,
      config: {
        tools: [{ googleMaps: {} }],
      },
    });

    const groundedPrompt = scoutResponse.text;
    console.log(`\n📍 Verified Location & Prompt:\n"${groundedPrompt}"\n`);

    console.log('📜 Generating historical context...\n');
    const factResponse = await client.models.generateContent({
      model: 'gemini-2.5-pro',
      contents: `Provide a concise historical fact sheet for ${userQuery} in the year ${year}.
                 Include:
                 1. Major events occurring at this location in ${year}
                 2. Architectural/landscape changes around this time
                 3. Social/cultural context
                 4. Notable figures or activities

                 Format as a brief, readable text (max 200 words).`,
    });

    const factSheet = factResponse.text;
    console.log(`--- Historical Context (${year}) ---`);
    console.log(factSheet);
    console.log('---\n');

    const imagePrompt = `A candid, street-level photograph taken in the year ${year}, capturing the location described in: ${groundedPrompt}.

PHOTOGRAPHIC STYLE:
${getEraStyle(year)}
Candid eye-level perspective, as if taken by a pedestrian or street photographer.

HISTORICAL CONTEXT (use this to inform the scene):
${factSheet}

SCENE DIRECTIVES:
- Architecture: Match buildings strictly to their ${year}-era condition and construction.
- Technology: Only include technology, infrastructure, and materials that existed at this location in ${year}.
- Fashion: All people must wear authentic clothing from ${year} for this region.
- Population: Infer crowd density from the historical context above.
- Lighting: Clear daylight with natural visibility unless the historical context describes a specific weather event.`;

    console.log('🎨 Final image prompt:\n', imagePrompt, '\n');

    const imageResponse = await client.models.generateContent({
      model: 'gemini-3-pro-image-preview',
      contents: imagePrompt,
      config: {
        responseModalities: ['IMAGE'],
        imageGenerationConfig: {
          numberOfImages: 1,
          aspectRatio: '16:9',
        },
      },
    });

    let imageCandidate = imageResponse.candidates?.[0]?.content?.parts?.[0];
    if (imageCandidate?.inlineData) {
      console.log('🔍 Checking for anachronisms...\n');
      const critiqueResponse = await client.models.generateContent({
        model: 'gemini-2.5-pro',
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: 'image/png',
                  data: imageCandidate.inlineData.data,
                },
              },
              {
                text: `This image is supposed to depict "${userQuery}" in the year ${year}.

Analyze it for historical inaccuracies or anachronisms. Consider:
- Architecture, building materials, and construction techniques
- Technology, vehicles, infrastructure (roads, lighting, wiring)
- Clothing and fashion on any visible people
- Signage, fonts, materials (plastic, neon, etc.)
- Vegetation and landscaping if relevant`,
              },
            ],
          },
        ],
        config: {
          responseMimeType: 'application/json',
          responseJsonSchema: VERDICT_SCHEMA,
        },
      });

      const critique = JSON.parse(critiqueResponse.text);
      console.log(`🔍 Verdict: ${critique.verdict}`);
      if (critique.issues.length) console.log(`   Issues: ${critique.issues.join(', ')}`);
      if (critique.corrections.length) console.log(`   Corrections: ${critique.corrections.join(', ')}`);
      console.log();

      if (critique.verdict === 'FAIL') {
        console.log('🔄 Regenerating with corrections...\n');

        const fixedResponse = await client.models.generateContent({
          model: 'gemini-3-pro-image-preview',
          contents: `${imagePrompt}

ADDITIONAL CORRECTIONS (fix these specific issues from a previous attempt):
- ${critique.corrections.join('\n- ')}`,
          config: {
            responseModalities: ['IMAGE'],
            imageGenerationConfig: {
              numberOfImages: 1,
              aspectRatio: '16:9',
            },
          },
        });

        const fixedCandidate = fixedResponse.candidates?.[0]?.content?.parts?.[0];
        if (fixedCandidate?.inlineData) {
          imageCandidate = fixedCandidate;
          console.log('✅ Corrected image generated.');
        }
      }

      const timestamp = Date.now();
      const filename = `output_${timestamp}.png`;
      fs.writeFileSync(filename, Buffer.from(imageCandidate.inlineData.data, 'base64'));
      console.log(`✅ Image saved: ${filename}`);

      const factFilename = `facts_${timestamp}.md`;
      fs.writeFileSync(factFilename, `# ${userQuery} (${year})\n\n${factSheet}`);
      console.log(`✅ Fact sheet saved: ${factFilename}`);
    }
  } catch (error) {
    console.error('❌ Error:', error.message);
  }
}

async function main() {
  console.log('🏛️  Historical Image Generator\n');

  const location = await promptUser('Enter location (e.g., "St Paul\'s Cathedral, London"): ');
  const yearInput = await promptUser('Enter year (e.g., 1944 or BC 200): ');
  const trimmed = yearInput.trim().toUpperCase();
  const isBC = trimmed.startsWith('BC');
  const num = parseInt(trimmed.replace(/^(BC|AD)\s*/i, ''), 10);
  const year = isBC ? -num : num;

  if (isNaN(num)) {
    console.error('❌ Invalid year. Please enter a number.');
    return;
  }

  const yearLabel = year < 0 ? `${Math.abs(year)} BC` : `${year} AD`;
  console.log(`\n🎨 Generating historical image for "${location}" in ${yearLabel}...\n`);
  await generateAccurateImage(location, yearLabel);
}

main();
