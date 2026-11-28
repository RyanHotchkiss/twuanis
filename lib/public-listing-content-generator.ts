import type { CanonicalFact } from '@/lib/canonical-listing-reader'

type DescriptionFact = CanonicalFact & { category_label?: string }

type Language = 'en' | 'es'

type PropertyData = {
  property_type?: string
  transaction_type?: string | null
  province?: string
  canton?: string
  district?: string
  property_area?: string | number
  construction_area?: string | number
  bedrooms?: string
  bathrooms?: string
  parking?: string
  year_built?: string
  canonical_facts?: DescriptionFact[]
  utility?: string[]
  environment?: string[]
  terrain?: string[]
  accessibility?: string[]
  legal_status?: string[]
  asking_price?: number
  currency?: 'USD' | 'CRC'
}

const propertyTypes: Record<string, [string, string]> = {
  house: ['House', 'Casa'],
  casa: ['House', 'Casa'],
  condo: ['Condo', 'Condominio'],
  condominium: ['Condo', 'Condominio'],
  condominio: ['Condo', 'Condominio'],
  apartment: ['Apartment', 'Apartamento'],
  apartamento: ['Apartment', 'Apartamento'],
  land: ['Land', 'Terreno'],
  terreno: ['Land', 'Terreno'],
  farm: ['Farm', 'Finca'],
  finca: ['Farm', 'Finca'],
  cabin: ['Cabin', 'Cabaña'],
  cabaña: ['Cabin', 'Cabaña'],
  'commercial property': [
    'Commercial Property',
    'Propiedad comercial'
  ],
  'propiedad comercial': [
    'Commercial Property',
    'Propiedad comercial'
  ]
}

function positiveNumber(value: unknown): number | null {
  if (
    typeof value !== 'number' &&
    typeof value !== 'string'
  ) return null

  if (String(value).trim() === '') return null

  const number = Number(value)

  return Number.isFinite(number) && number > 0
    ? number
    : null
}

function formatNumber(
  value: number,
  language: Language
): string {
  return new Intl.NumberFormat(
    'en-US',
    {
      maximumFractionDigits: 20
    }
  ).format(value)
}

function locationOf(data: PropertyData): string {
  const locations = [
    data.district,
    data.canton,
    data.province
  ]
    .map(value => String(value ?? '').trim())
    .filter(Boolean)

  return locations
    .filter((value, index, all) =>
      all.findIndex(item =>
        item.toLowerCase() === value.toLowerCase()
      ) === index
    )
    .join(', ')
}

function typeOf(
  data: PropertyData,
  language: Language
): string {
  const raw = String(data.property_type ?? '').trim()

  const translated = propertyTypes[raw.toLowerCase()]

  return translated
    ? translated[language === 'es' ? 1 : 0]
    : raw || (language === 'es' ? 'Propiedad' : 'Property')
}

function transactionOf(
  data: PropertyData,
  language: Language
): string {
  if (data.transaction_type === 'sale') {
    return language === 'es' ? 'en venta' : 'for Sale'
  }

  if (data.transaction_type === 'rent') {
    return language === 'es' ? 'en alquiler' : 'for Rent'
  }

  return ''
}

function priceOf(
  data: PropertyData,
  language: Language
): string | null {
  const amount = positiveNumber(data.asking_price)

  if (
    amount === null ||
    (data.currency !== 'USD' && data.currency !== 'CRC')
  ) return null

  const symbol = data.currency === 'USD' ? '$' : '₡'

  return `${symbol}${formatNumber(amount, language)}`
}

export function generatePublicListingTitle(
  data: PropertyData,
  language: Language
): string {
  const type = typeOf(data, language)
  const location = locationOf(data)
  const transaction = transactionOf(data, language)

  const normalizedType = typeOf(data, 'en').toLowerCase()

  const landOnly = normalizedType === 'land'
  const farm = normalizedType === 'farm'

  const residential = [
    'house',
    'condo',
    'apartment',
    'cabin'
  ].includes(normalizedType)

  const bedrooms = positiveNumber(data.bedrooms)

  const area = positiveNumber(
    landOnly || farm
      ? data.property_area
      : data.construction_area
  )

  const areaText = area === null
    ? ''
    : `${formatNumber(area, language)} m²`

  if (language === 'es') {
    return [
      type,
      residential && bedrooms !== null
        ? `de ${formatNumber(bedrooms, language)} ${
            bedrooms === 1 ? 'habitación' : 'habitaciones'
          }`
        : '',
      areaText
        ? residential && bedrooms !== null
          ? `con ${areaText} de construcción`
          : `de ${areaText}`
        : '',
      transaction,
      location ? `en ${location}` : ''
    ].filter(Boolean).join(' ')
  }

  return [
    residential && bedrooms !== null
      ? `${formatNumber(bedrooms, language)}-Bedroom`
      : '',
    areaText,
    type,
    transaction,
    location ? `in ${location}` : ''
  ].filter(Boolean).join(' ')
}

function formatDescriptionFact(
  fact: DescriptionFact,
  language: Language
): string | null {
  const spanish = language === 'es'

  const format = (value: string | null): string | null => {
    if (value === null || value.trim() === '') return null

    const numeric = Number(value)

    if (!Number.isFinite(numeric) || numeric < 0) {
      return null
    }

    return formatNumber(numeric, language)
  }

  if (fact.kind === 'exact') {
    return format(fact.exact_value)
  }

  if (fact.kind === 'category') {
    return fact.category_label?.trim() || null
  }

  if (fact.kind === 'range') {
    const lower = format(fact.range_lower)
    const upper = format(fact.range_upper)

    const conditions: string[] = []

    if (lower !== null) {
      conditions.push(
        fact.lower_inclusive
          ? spanish
            ? `${lower} o más`
            : `${lower} or more`
          : spanish
            ? `más de ${lower}`
            : `more than ${lower}`
      )
    }

    if (upper !== null) {
      conditions.push(
        fact.upper_inclusive
          ? spanish
            ? `${upper} o menos`
            : `${upper} or less`
          : spanish
            ? `menos de ${upper}`
            : `less than ${upper}`
      )
    }

    return conditions.length
      ? conditions.join(spanish ? ' y ' : ' and ')
      : null
  }

  return null
}

export function generatePublicListingDescription(
  data: PropertyData,
  language: Language
): string {
  const sentences: string[] = []

  const type = typeOf(data, language)
  const location = locationOf(data)
  const transaction = transactionOf(data, language)
  const propertyArea = positiveNumber(data.property_area)
  const constructionArea = positiveNumber(
    data.construction_area
  )


  const price = priceOf(data, language)

  const number = (value: number) =>
    formatNumber(value, language)

  const spanish = language === 'es'

  const introduction = [
    type,
    spanish ? transaction : transaction.toLowerCase(),
    location
      ? `${spanish ? 'en' : 'in'} ${location}, Costa Rica`
      : ''
  ].filter(Boolean).join(' ')

  sentences.push(`${introduction}.`)

  if (
    propertyArea !== null &&
    constructionArea !== null
  ) {
    sentences.push(
      spanish
        ? `La propiedad cuenta con ${number(propertyArea)} m² de terreno y ${number(constructionArea)} m² de construcción.`
        : `The property includes ${number(propertyArea)} m² of land and ${number(constructionArea)} m² of construction.`
    )
  } else {
    if (propertyArea !== null) {
      sentences.push(
        spanish
          ? `La superficie del terreno es de ${number(propertyArea)} m².`
          : `The property has a land area of ${number(propertyArea)} m².`
      )
    }

    if (constructionArea !== null) {
      sentences.push(
        spanish
          ? `El área de construcción es de ${number(constructionArea)} m².`
          : `The construction area is ${number(constructionArea)} m².`
      )
    }
  }

  const facts = new Map((data.canonical_facts ?? []).map(fact => [fact.dimension, fact]))
  const factText = (dimension: string): string | null => { const fact = facts.get(dimension); return fact ? formatDescriptionFact(fact, language) : null }
  const join = (values: string[]) => new Intl.ListFormat(spanish ? 'es' : 'en', {style: 'long', type: 'conjunction'}).format(values)

  // PROPERTY CONFIGURATION

  const configuration: string[] = []

  const configurationDimensions = [
    {
      dimension: 'bedrooms',
      singular: spanish ? 'habitación' : 'bedroom',
      plural: spanish ? 'habitaciones' : 'bedrooms',
      zero: spanish
        ? 'sin habitaciones independientes'
        : 'no separate bedrooms',
      label: spanish ? 'Habitaciones' : 'Bedrooms',
      fallback: data.bedrooms
    },
    {
      dimension: 'bathrooms',
      singular: spanish ? 'baño' : 'bathroom',
      plural: spanish ? 'baños' : 'bathrooms',
      zero: spanish
        ? 'sin baños'
        : 'no bathrooms',
      label: spanish ? 'Baños' : 'Bathrooms',
      fallback: data.bathrooms
    },
    {
      dimension: 'parking',
      singular: spanish
        ? 'espacio de estacionamiento'
        : 'parking space',
      plural: spanish
        ? 'espacios de estacionamiento'
        : 'parking spaces',
      zero: spanish
        ? 'sin espacios de estacionamiento'
        : 'no parking spaces',
      label: spanish
        ? 'Estacionamiento'
        : 'Parking',
      fallback: data.parking
    }
  ]

  const nonExactConfiguration: string[] = []

  for (const item of configurationDimensions) {
    const fact = facts.get(item.dimension)

    if (fact && fact.kind !== 'exact') {
      const text = factText(item.dimension)

      if (text !== null) {
        nonExactConfiguration.push(
          `${item.label}: ${text}.`
        )
      }

      continue
    }

    const raw = fact
      ? fact.exact_value
      : item.fallback

    if (
      raw === null ||
      raw === undefined ||
      String(raw).trim() === ''
    ) continue

    const value = Number(raw)

    if (!Number.isFinite(value) || value < 0) {
      continue
    }

    if (value === 0) {
      configuration.push(item.zero)
      continue
    }

    configuration.push(
      `${number(value)} ${
        value === 1
          ? item.singular
          : item.plural
      }`
    )
  }

  const configurationSentences: string[] = []

  if (configuration.length) {
    configurationSentences.push(
      spanish
        ? `Configuración de la propiedad: ${join(configuration)}.`
        : `Property configuration: ${join(configuration)}.`
    )
  }

  configurationSentences.push(
    ...nonExactConfiguration
  )

  if (configurationSentences.length) {
    sentences.push(
      configurationSentences.join(' ')
    )
  }

  // CONSTRUCTION YEAR

  const yearFact = facts.get('year_built')

  if (yearFact) {
    if (yearFact.kind === 'exact') {
      const year = Number(yearFact.exact_value)

      if (
        Number.isInteger(year) &&
        year > 0
      ) {
        sentences.push(
          spanish
            ? `La propiedad registra un año de construcción de ${year}.`
            : `The recorded year of construction is ${year}.`
        )
      }
    }

    if (yearFact.kind === 'category') {
      const label = factText('year_built')

      if (label) {
        sentences.push(
          spanish
            ? `Período de construcción registrado: ${label}.`
            : `Recorded construction period: ${label}.`
        )
      }
    }

    if (yearFact.kind === 'range') {
      const conditions: string[] = []

      if (yearFact.range_lower !== null) {
        const year = yearFact.range_lower

        conditions.push(
          yearFact.lower_inclusive
            ? spanish
              ? `en ${year} o después`
              : `in ${year} or later`
            : spanish
              ? `después de ${year}`
              : `after ${year}`
        )
      }

      if (yearFact.range_upper !== null) {
        const year = yearFact.range_upper

        conditions.push(
          yearFact.upper_inclusive
            ? spanish
              ? `en ${year} o antes`
              : `in ${year} or earlier`
            : spanish
              ? `antes de ${year}`
              : `before ${year}`
        )
      }

      if (conditions.length) {
        sentences.push(
          spanish
            ? `La construcción se registra ${conditions.join(' y ')}.`
            : `Construction is recorded as having occurred ${conditions.join(' and ')}.`
        )
      }
    }
  } else {
    const year = positiveNumber(data.year_built)

    if (
      year !== null &&
      Number.isInteger(year)
    ) {
      sentences.push(
        spanish
          ? `Año de construcción registrado: ${year}.`
          : `Recorded construction year: ${year}.`
      )
    }
  }


  const sections: [
    string[] | undefined,
    string,
    string
  ][] = [
    [data.environment, 'Environment', 'Entorno'],
    [data.utility, 'Available utilities', 'Servicios disponibles'],
    [data.terrain, 'Terrain characteristics', 'Características del terreno'],
    [data.accessibility, 'Accessibility', 'Accesibilidad'],
    [data.legal_status, 'Recorded legal status', 'Condición legal registrada']
  ]

  for (const [values, english, spanishLabel] of sections) {
    const items = (values ?? [])
      .map(value => value.trim())
      .filter(Boolean)

    if (items.length) {
      sentences.push(
        `${spanish ? spanishLabel : english}: ${items.join(', ')}.`
      )
    }
  }

  if (price && data.transaction_type === 'sale') {
    sentences.push(
      spanish
        ? `El precio de venta anunciado es de ${price}.`
        : `The advertised asking price is ${price}.`
    )
  }

  if (price && data.transaction_type === 'rent') {
    sentences.push(
      spanish
        ? `El alquiler mensual anunciado es de ${price}.`
        : `The advertised monthly rent is ${price}.`
    )
  }

  return sentences.join(' ')
}