import '../bootstrap-env.js';
import { DataSource } from 'typeorm';
import { loadEnv } from '../config/env.js';
import { typeOrmOptions } from './typeorm-options.js';

export default new DataSource(typeOrmOptions(loadEnv(), { primaryOnly: true }));
