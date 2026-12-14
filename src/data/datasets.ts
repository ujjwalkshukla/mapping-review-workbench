import northstarRaw from './northstar.json';
import bridgewellRaw from './bridgewell.json';
import type { DatasetDefinition, DatasetId } from '../types';

export const DATASETS: Record<DatasetId, DatasetDefinition> = {
  northstar: northstarRaw as DatasetDefinition,
  bridgewell: bridgewellRaw as DatasetDefinition,
};
