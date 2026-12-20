import { describe, it, expect } from 'vitest'
import {
  HttpStatus,
  NotFoundException,
  BadRequestException,
  ConflictException,
  TooManyRequestsException,
  type HttpStatusCode,
} from '../../src/exceptions/http-exception.js'

describe('HttpStatus enum', () => {
  it('test_common_status_codes', () => {
    expect(HttpStatus.OK).toBe(200)
    expect(HttpStatus.CREATED).toBe(201)
    expect(HttpStatus.NO_CONTENT).toBe(204)
    expect(HttpStatus.BAD_REQUEST).toBe(400)
    expect(HttpStatus.UNAUTHORIZED).toBe(401)
    expect(HttpStatus.FORBIDDEN).toBe(403)
    expect(HttpStatus.NOT_FOUND).toBe(404)
    expect(HttpStatus.CONFLICT).toBe(409)
    expect(HttpStatus.UNPROCESSABLE_ENTITY).toBe(422)
    expect(HttpStatus.TOO_MANY_REQUESTS).toBe(429)
    expect(HttpStatus.INTERNAL_SERVER_ERROR).toBe(500)
    expect(HttpStatus.SERVICE_UNAVAILABLE).toBe(503)
  })

  it('test_type_safety', () => {
    // HttpStatusCode is a union of literal numbers
    const status: HttpStatusCode = HttpStatus.NOT_FOUND
    expect(status).toBe(404)
  })
})

describe('HttpException hierarchy', () => {
  it('test_exception_has_correct_code_string', () => {
    expect(new NotFoundException().code).toBe('NOT_FOUND')
    expect(new ConflictException().code).toBe('CONFLICT')
    expect(new TooManyRequestsException().code).toBe('TOO_MANY_REQUESTS')
  })

  it('test_default_message', () => {
    expect(new NotFoundException().message).toBe('Not Found')
    expect(new BadRequestException().message).toBe('Bad Request')
    expect(new TooManyRequestsException().message).toBe('Too Many Requests')
  })
})
