export const typeDefs = /* GraphQL */ `
  type Profile {
    username: String!
    displayName: String
    bio: String
    avatarUrl: String
    followerCount: Int!
    followingCount: Int!
    isFollowing: Boolean!
    isOwnProfile: Boolean!
    writings(page: Int): WritingPage!
    followers(page: Int): ProfilePage!
    following(page: Int): ProfilePage!
  }

  type Writing {
    id: ID!
    title: String!
    slug: String!
    excerpt: String
    categoryName: String
    publishedAt: String!
    author: Profile!
    likesCount: Int!
    likedByMe: Boolean!
  }

  type WritingPage {
    items: [Writing!]!
    page: Int!
    hasMore: Boolean!
  }

  type ProfilePage {
    items: [Profile!]!
    page: Int!
    total: Int!
  }

  type LikeResult {
    liked: Boolean!
    count: Int!
  }

  type FollowResult {
    following: Boolean!
  }

  type WritingReview {
    feedback: String!
    suggestions: [String!]!
  }

  type Query {
    """Feed público paginado — não requer autenticação"""
    feed(page: Int): WritingPage!

    """Feed de quem o usuário autenticado segue"""
    myFeed(page: Int): WritingPage!

    """Perfil público com writings, counts e relação com o viewer"""
    profile(username: String!): Profile

    """Writing individual pelo slug"""
    writing(slug: String!): Writing

    """Revisão de um writing pelo Llama via Workers AI — requer autenticação"""
    reviewWriting(writingId: ID!): WritingReview!
  }

  type Mutation {
    follow(username: String!): FollowResult!
    unfollow(username: String!): FollowResult!
    like(writingId: ID!): LikeResult!
    unlike(writingId: ID!): LikeResult!
  }
`
