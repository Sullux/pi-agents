const toSlug = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const assertValidSlug = (name, kind = 'item') => {
  const slug = toSlug(name)
  if (!slug) {
    throw new Error(
      `Invalid ${kind} name '${name}': must contain at least one letter or digit.`,
    )
  }
  return slug
}

const findSlugConflict = (
  items = [],
  candidateName,
  { excludeSlug = null } = {},
) => {
  const slug = toSlug(candidateName)
  if (!slug) return null
  for (const item of items) {
    const existingSlug =
      typeof item === 'string'
        ? toSlug(item)
        : item.slug || toSlug(item.name || item.title || '')
    if (!existingSlug || existingSlug === excludeSlug) continue
    if (existingSlug === slug) {
      const existingName =
        typeof item === 'string'
          ? item
          : item.title || item.name || existingSlug
      return { slug, existingName }
    }
  }
  return null
}

const assertNoSlugConflict = (
  items,
  candidateName,
  { excludeSlug = null, kind = 'item' } = {},
) => {
  const slug = assertValidSlug(candidateName, kind)
  const conflict = findSlugConflict(items, candidateName, { excludeSlug })
  if (conflict) {
    throw new Error(
      `"${candidateName}" conflicts with existing ${kind} "${conflict.existingName}" (slug "${conflict.slug}").`,
    )
  }
  return slug
}

module.exports = {
  toSlug,
  assertValidSlug,
  findSlugConflict,
  assertNoSlugConflict,
}
