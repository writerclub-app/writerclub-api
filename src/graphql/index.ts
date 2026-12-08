/// <reference path="../../worker-configuration.d.ts" />
import { createYoga, createSchema } from 'graphql-yoga'
import { typeDefs } from './schema'
import { resolvers } from './resolvers'
import { buildContext, type Bindings } from './context'

export function createGraphQLHandler(env: Bindings) {
  const schema = createSchema({ typeDefs, resolvers })

  return createYoga<Bindings>({
    schema,
    context: ({ request }) => buildContext(request, env),
    graphqlEndpoint: '/graphql',
    // GraphiQL disponível em dev (desabilitar em prod se preferir)
    graphiql: true,
    fetchAPI: { Response, Request, ReadableStream },
  })
}
