import { DocumentNode, visit } from 'graphql';
import * as authDocuments from '../auth';
import * as generated from '../../generated/graphql';

const isDocument = (value: unknown): value is DocumentNode =>
  (value as DocumentNode | undefined)?.kind === 'Document';

/** Export names of the documents that contain an operation and select `fieldName`. */
function operationsSelecting(module: Record<string, unknown>, fieldName: string): string[] {
  return Object.entries(module)
    .filter(([, doc]) => {
      if (!isDocument(doc)) return false;
      if (!doc.definitions.some((d) => d.kind === 'OperationDefinition')) return false;
      let selected = false;
      visit(doc, {
        Field(node) {
          if (node.name.value === fieldName) selected = true;
        },
      });
      return selected;
    })
    .map(([name]) => name)
    .sort();
}

describe('auth GraphQL device fields', () => {
  // Sanity check: the walker finds fields and expands fragments.
  it('finds fields selected through a fragment', () => {
    expect(operationsSelecting(authDocuments, 'lastIPAddress')).toEqual(
      expect.arrayContaining(['CHECK_DEVICE_AUTHORIZATION', 'GET_DEVICES', 'UPDATE_DEVICE'])
    );
  });

  it('requests the fingerprint only for the admin device list', () => {
    expect(operationsSelecting(authDocuments, 'fingerprint')).toEqual(['GET_DEVICES']);
  });

  it('keeps the generated documents in step', () => {
    expect(operationsSelecting(generated, 'fingerprint')).toEqual(['GetDevicesDocument']);
  });

  it('selects only summary fields for the settings device card', () => {
    const fieldNames = (doc: DocumentNode) => {
      const names: string[] = [];
      visit(doc, {
        Field(node) {
          names.push(node.name.value);
        },
      });
      return names;
    };
    const summaryFields = ['devices', 'id', 'name', 'isAuthorized', 'defaultRole'];
    expect(fieldNames(authDocuments.GET_DEVICE_SUMMARIES)).toEqual(summaryFields);
    expect(fieldNames(generated.GetDeviceSummariesDocument)).toEqual(summaryFields);
  });

  it('still sends the fingerprint variable when a device checks in or registers', () => {
    const variableNames = (doc: DocumentNode) =>
      doc.definitions.flatMap((d) =>
        d.kind === 'OperationDefinition'
          ? (d.variableDefinitions ?? []).map((v) => v.variable.name.value)
          : []
      );
    expect(variableNames(authDocuments.CHECK_DEVICE_AUTHORIZATION)).toContain('fingerprint');
    expect(variableNames(authDocuments.REGISTER_DEVICE)).toContain('fingerprint');
    expect(variableNames(authDocuments.AUTHORIZE_DEVICE)).toContain('fingerprint');
  });
});
