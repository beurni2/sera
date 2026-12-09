// NEGATIVE FIXTURE: model inference from product code — the deterministic-only
// gate MUST fail on this file. Not real code; never imported.
import { GoogleGenerativeAI } from '@google/generative-ai';
export const client = new GoogleGenerativeAI('');
