import {
  GET_FIXTURE_DEFINITIONS,
  GET_MANUFACTURERS,
  GET_MODELS,
  CREATE_FIXTURE_INSTANCE,
  UPDATE_FIXTURE_INSTANCE,
  DELETE_FIXTURE_INSTANCE,
  GET_PROJECT_FIXTURES,
  GET_PROJECT_FIXTURE_IDS,
  REORDER_PROJECT_FIXTURES,
  REORDER_LOOK_FIXTURES,
  SUGGEST_CHANNEL_ASSIGNMENT,
  GET_CHANNEL_MAP,
} from '../fixtures';

describe('GraphQL Fixtures', () => {
  describe('Query exports', () => {
    it('exports GET_FIXTURE_DEFINITIONS query', () => {
      expect(GET_FIXTURE_DEFINITIONS).toBeDefined();
      expect(GET_FIXTURE_DEFINITIONS.kind).toBe('Document');
    });

    it('exports GET_MANUFACTURERS query', () => {
      expect(GET_MANUFACTURERS).toBeDefined();
      expect(GET_MANUFACTURERS.kind).toBe('Document');
    });

    it('exports GET_MODELS query', () => {
      expect(GET_MODELS).toBeDefined();
      expect(GET_MODELS.kind).toBe('Document');
    });

    it('exports GET_PROJECT_FIXTURES query', () => {
      expect(GET_PROJECT_FIXTURES).toBeDefined();
      expect(GET_PROJECT_FIXTURES.kind).toBe('Document');
    });

    it('exports GET_PROJECT_FIXTURE_IDS query', () => {
      expect(GET_PROJECT_FIXTURE_IDS).toBeDefined();
      expect(GET_PROJECT_FIXTURE_IDS.kind).toBe('Document');
    });

    it('exports SUGGEST_CHANNEL_ASSIGNMENT query', () => {
      expect(SUGGEST_CHANNEL_ASSIGNMENT).toBeDefined();
      expect(SUGGEST_CHANNEL_ASSIGNMENT.kind).toBe('Document');
    });

    it('exports GET_CHANNEL_MAP query', () => {
      expect(GET_CHANNEL_MAP).toBeDefined();
      expect(GET_CHANNEL_MAP.kind).toBe('Document');
    });
  });

  describe('Mutation exports', () => {
    it('exports CREATE_FIXTURE_INSTANCE mutation', () => {
      expect(CREATE_FIXTURE_INSTANCE).toBeDefined();
      expect(CREATE_FIXTURE_INSTANCE.kind).toBe('Document');
    });

    it('exports UPDATE_FIXTURE_INSTANCE mutation', () => {
      expect(UPDATE_FIXTURE_INSTANCE).toBeDefined();
      expect(UPDATE_FIXTURE_INSTANCE.kind).toBe('Document');
    });

    it('exports DELETE_FIXTURE_INSTANCE mutation', () => {
      expect(DELETE_FIXTURE_INSTANCE).toBeDefined();
      expect(DELETE_FIXTURE_INSTANCE.kind).toBe('Document');
    });

    it('exports REORDER_PROJECT_FIXTURES mutation', () => {
      expect(REORDER_PROJECT_FIXTURES).toBeDefined();
      expect(REORDER_PROJECT_FIXTURES.kind).toBe('Document');
    });

    it('exports REORDER_LOOK_FIXTURES mutation', () => {
      expect(REORDER_LOOK_FIXTURES).toBeDefined();
      expect(REORDER_LOOK_FIXTURES.kind).toBe('Document');
    });
  });

  describe('GraphQL document validation', () => {
    it('all queries are valid GraphQL documents', () => {
      const queries = [
        GET_FIXTURE_DEFINITIONS,
        GET_MANUFACTURERS,
        GET_MODELS,
        GET_PROJECT_FIXTURES,
        SUGGEST_CHANNEL_ASSIGNMENT,
        GET_CHANNEL_MAP,
      ];

      queries.forEach(query => {
        expect(query.kind).toBe('Document');
        expect(query.definitions).toBeDefined();
        expect(query.definitions.length).toBeGreaterThan(0);
      });
    });

    it('all mutations are valid GraphQL documents', () => {
      const mutations = [
        CREATE_FIXTURE_INSTANCE,
        UPDATE_FIXTURE_INSTANCE,
        DELETE_FIXTURE_INSTANCE,
        REORDER_PROJECT_FIXTURES,
        REORDER_LOOK_FIXTURES,
      ];

      mutations.forEach(mutation => {
        expect(mutation.kind).toBe('Document');
        expect(mutation.definitions).toBeDefined();
        expect(mutation.definitions.length).toBeGreaterThan(0);
      });
    });

    it('operations have valid definitions', () => {
      const operations = [
        GET_FIXTURE_DEFINITIONS,
        CREATE_FIXTURE_INSTANCE,
        UPDATE_FIXTURE_INSTANCE,
        DELETE_FIXTURE_INSTANCE,
      ];

      operations.forEach(operation => {
        const definition = operation.definitions[0];
        expect(definition.kind).toBe('OperationDefinition');
      });
    });
  });

  describe('Query structure validation', () => {
    it('GET_FIXTURE_DEFINITIONS contains expected content', () => {
      const queryString = GET_FIXTURE_DEFINITIONS.loc?.source.body;
      expect(queryString).toContain('query');
      expect(queryString?.toLowerCase()).toContain('fixturedefinitions');
      expect(queryString).toContain('$filter');
    });

    it('GET_MANUFACTURERS contains expected content', () => {
      const queryString = GET_MANUFACTURERS.loc?.source.body;
      expect(queryString).toContain('query');
      expect(queryString?.toLowerCase()).toContain('manufacturers');
      expect(queryString).toContain('$search');
    });

    it('GET_MODELS contains expected content', () => {
      const queryString = GET_MODELS.loc?.source.body;
      expect(queryString).toContain('query');
      expect(queryString?.toLowerCase()).toContain('models');
      expect(queryString).toContain('$manufacturer');
      expect(queryString).toContain('$search');
    });

    it('GET_PROJECT_FIXTURES contains expected content', () => {
      const queryString = GET_PROJECT_FIXTURES.loc?.source.body;
      expect(queryString).toContain('query');
      expect(queryString?.toLowerCase()).toContain('projectfixtures');
      expect(queryString).toContain('$projectId');
    });

    it('GET_PROJECT_FIXTURE_IDS needs a project ID and leaves out channels', () => {
      const queryString = GET_PROJECT_FIXTURE_IDS.loc?.source.body;
      expect(queryString).toContain('query GetProjectFixtureIds(');
      expect(queryString).toContain('$projectId: ID!');
      expect(queryString).toContain('project(id: $projectId)');
      expect(queryString).toContain('fixtures');
      expect(queryString).not.toContain('channels');
    });

    it('SUGGEST_CHANNEL_ASSIGNMENT contains expected content', () => {
      const queryString = SUGGEST_CHANNEL_ASSIGNMENT.loc?.source.body;
      expect(queryString).toContain('query');
      expect(queryString?.toLowerCase()).toContain('suggestchannelassignment');
      expect(queryString).toContain('$input');
      expect(queryString).toContain('assignments');
      expect(queryString).toContain('startChannel');
      expect(queryString).toContain('channelCount');
    });

    it('GET_CHANNEL_MAP contains expected content', () => {
      const queryString = GET_CHANNEL_MAP.loc?.source.body;
      expect(queryString).toContain('query');
      expect(queryString?.toLowerCase()).toContain('channelmap');
      expect(queryString).toContain('$projectId');
      expect(queryString).toContain('$universe');
      expect(queryString).toContain('universes');
      expect(queryString).toContain('availableChannels');
    });
  });

  describe('Mutation structure validation', () => {
    it('CREATE_FIXTURE_INSTANCE contains expected content', () => {
      const mutationString = CREATE_FIXTURE_INSTANCE.loc?.source.body;
      expect(mutationString).toContain('mutation');
      expect(mutationString?.toLowerCase()).toContain('createfixtureinstance');
      expect(mutationString).toContain('$input');
    });

    it('UPDATE_FIXTURE_INSTANCE contains expected content', () => {
      const mutationString = UPDATE_FIXTURE_INSTANCE.loc?.source.body;
      expect(mutationString).toContain('mutation');
      expect(mutationString?.toLowerCase()).toContain('updatefixtureinstance');
      expect(mutationString).toContain('$id');
      expect(mutationString).toContain('$input');
    });

    it('DELETE_FIXTURE_INSTANCE contains expected content', () => {
      const mutationString = DELETE_FIXTURE_INSTANCE.loc?.source.body;
      expect(mutationString).toContain('mutation');
      expect(mutationString?.toLowerCase()).toContain('deletefixtureinstance');
      expect(mutationString).toContain('$id');
    });

    it('REORDER_PROJECT_FIXTURES contains expected content', () => {
      const mutationString = REORDER_PROJECT_FIXTURES.loc?.source.body;
      expect(mutationString).toContain('mutation');
      expect(mutationString?.toLowerCase()).toContain('reorderprojectfixtures');
      expect(mutationString).toContain('$projectId');
      expect(mutationString).toContain('$fixtureOrders');
    });

    it('REORDER_LOOK_FIXTURES contains expected content', () => {
      const mutationString = REORDER_LOOK_FIXTURES.loc?.source.body;
      expect(mutationString).toContain('mutation');
      expect(mutationString?.toLowerCase()).toContain('reorderlookfixtures');
      expect(mutationString).toContain('$lookId');
      expect(mutationString).toContain('$fixtureOrders');
    });
  });

  describe('Variable requirements', () => {
    it('GET_FIXTURE_DEFINITIONS accepts filter variable', () => {
      const operation = GET_FIXTURE_DEFINITIONS.definitions[0];
      if (operation.kind === 'OperationDefinition' && operation.variableDefinitions) {
        const hasFilterVariable = operation.variableDefinitions.some(varDef =>
          varDef.variable.name.value === 'filter'
        );
        expect(hasFilterVariable).toBe(true);
      }
    });

    it('GET_MANUFACTURERS requires search variable', () => {
      const operation = GET_MANUFACTURERS.definitions[0];
      if (operation.kind === 'OperationDefinition' && operation.variableDefinitions) {
        const hasSearchVariable = operation.variableDefinitions.some(varDef =>
          varDef.variable.name.value === 'search'
        );
        expect(hasSearchVariable).toBe(true);
      }
    });

    it('GET_MODELS requires manufacturer and search variables', () => {
      const operation = GET_MODELS.definitions[0];
      if (operation.kind === 'OperationDefinition' && operation.variableDefinitions) {
        const variableNames = operation.variableDefinitions.map(varDef =>
          varDef.variable.name.value
        );
        expect(variableNames).toContain('manufacturer');
        expect(variableNames).toContain('search');
      }
    });

    it('GET_PROJECT_FIXTURES requires projectId variable', () => {
      const operation = GET_PROJECT_FIXTURES.definitions[0];
      if (operation.kind === 'OperationDefinition' && operation.variableDefinitions) {
        const hasProjectIdVariable = operation.variableDefinitions.some(varDef =>
          varDef.variable.name.value === 'projectId'
        );
        expect(hasProjectIdVariable).toBe(true);
      }
    });

    it('CREATE_FIXTURE_INSTANCE requires input variable', () => {
      const operation = CREATE_FIXTURE_INSTANCE.definitions[0];
      if (operation.kind === 'OperationDefinition' && operation.variableDefinitions) {
        const hasInputVariable = operation.variableDefinitions.some(varDef =>
          varDef.variable.name.value === 'input'
        );
        expect(hasInputVariable).toBe(true);
      }
    });

    it('UPDATE_FIXTURE_INSTANCE requires id and input variables', () => {
      const operation = UPDATE_FIXTURE_INSTANCE.definitions[0];
      if (operation.kind === 'OperationDefinition' && operation.variableDefinitions) {
        const variableNames = operation.variableDefinitions.map(varDef =>
          varDef.variable.name.value
        );
        expect(variableNames).toContain('id');
        expect(variableNames).toContain('input');
      }
    });

    it('DELETE_FIXTURE_INSTANCE requires id variable', () => {
      const operation = DELETE_FIXTURE_INSTANCE.definitions[0];
      if (operation.kind === 'OperationDefinition' && operation.variableDefinitions) {
        const hasIdVariable = operation.variableDefinitions.some(varDef =>
          varDef.variable.name.value === 'id'
        );
        expect(hasIdVariable).toBe(true);
      }
    });

    it('SUGGEST_CHANNEL_ASSIGNMENT requires input variable', () => {
      const operation = SUGGEST_CHANNEL_ASSIGNMENT.definitions[0];
      if (operation.kind === 'OperationDefinition' && operation.variableDefinitions) {
        const hasInputVariable = operation.variableDefinitions.some(varDef =>
          varDef.variable.name.value === 'input'
        );
        expect(hasInputVariable).toBe(true);
      }
    });

    it('GET_CHANNEL_MAP requires projectId variable', () => {
      const operation = GET_CHANNEL_MAP.definitions[0];
      if (operation.kind === 'OperationDefinition' && operation.variableDefinitions) {
        const hasProjectIdVariable = operation.variableDefinitions.some(varDef =>
          varDef.variable.name.value === 'projectId'
        );
        expect(hasProjectIdVariable).toBe(true);
      }
    });

    it('GET_CHANNEL_MAP accepts optional universe variable', () => {
      const operation = GET_CHANNEL_MAP.definitions[0];
      if (operation.kind === 'OperationDefinition' && operation.variableDefinitions) {
        const hasUniverseVariable = operation.variableDefinitions.some(varDef =>
          varDef.variable.name.value === 'universe'
        );
        expect(hasUniverseVariable).toBe(true);
      }
    });
  });

  describe('Field selections', () => {
    it('fixture queries include essential fields', () => {
      const queryString = GET_FIXTURE_DEFINITIONS.loc?.source.body;
      expect(queryString).toContain('id');
      expect(queryString).toContain('manufacturer');
      expect(queryString).toContain('model');
      expect(queryString).toContain('type');
    });

    it('project fixtures query includes detailed fields', () => {
      const queryString = GET_PROJECT_FIXTURES.loc?.source.body;
      expect(queryString).toContain('fixtures');
      expect(queryString).toContain('universe');
      expect(queryString).toContain('startChannel');
      expect(queryString).toContain('channels');
    });

    it('fixture mutations include required response fields', () => {
      const mutationString = CREATE_FIXTURE_INSTANCE.loc?.source.body;
      expect(mutationString).toContain('id');
      expect(mutationString).toContain('name');
      expect(mutationString).toContain('channelCount');
    });

    it('SUGGEST_CHANNEL_ASSIGNMENT includes assignment fields', () => {
      const queryString = SUGGEST_CHANNEL_ASSIGNMENT.loc?.source.body;
      expect(queryString).toContain('universe');
      expect(queryString).toContain('assignments');
      expect(queryString).toContain('fixtureName');
      expect(queryString).toContain('manufacturer');
      expect(queryString).toContain('model');
      expect(queryString).toContain('startChannel');
      expect(queryString).toContain('endChannel');
      expect(queryString).toContain('channelCount');
      expect(queryString).toContain('totalChannelsNeeded');
      expect(queryString).toContain('availableChannelsRemaining');
    });

    it('GET_CHANNEL_MAP includes universe and fixture fields', () => {
      const queryString = GET_CHANNEL_MAP.loc?.source.body;
      expect(queryString).toContain('projectId');
      expect(queryString).toContain('universes');
      expect(queryString).toContain('universe');
      expect(queryString).toContain('fixtures');
      expect(queryString).toContain('startChannel');
      expect(queryString).toContain('endChannel');
      expect(queryString).toContain('channelCount');
      expect(queryString).toContain('availableChannels');
      expect(queryString).toContain('usedChannels');
    });
  });

  describe('Operation types', () => {
    it('queries have correct operation type', () => {
      const queries = [
        GET_FIXTURE_DEFINITIONS,
        GET_MANUFACTURERS,
        GET_MODELS,
        GET_PROJECT_FIXTURES,
        SUGGEST_CHANNEL_ASSIGNMENT,
        GET_CHANNEL_MAP,
      ];
      queries.forEach(query => {
        const operation = query.definitions[0];
        if (operation.kind === 'OperationDefinition') {
          expect(operation.operation).toBe('query');
        }
      });
    });

    it('mutations have correct operation type', () => {
      const mutations = [
        CREATE_FIXTURE_INSTANCE,
        UPDATE_FIXTURE_INSTANCE,
        DELETE_FIXTURE_INSTANCE,
        REORDER_PROJECT_FIXTURES,
        REORDER_LOOK_FIXTURES,
      ];
      mutations.forEach(mutation => {
        const operation = mutation.definitions[0];
        if (operation.kind === 'OperationDefinition') {
          expect(operation.operation).toBe('mutation');
        }
      });
    });
  });
});