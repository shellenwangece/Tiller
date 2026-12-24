import { mergeConfig } from 'vitest/config';
import base from '../../tools/test-setup/vitest.base.ts';
import { phoneApp } from './phone-app.ts';

export default mergeConfig(base, { plugins: [phoneApp()] });
