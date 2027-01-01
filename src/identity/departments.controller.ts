import { Controller, Get } from '@nestjs/common';
import type { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { CompanyDb } from './access.guard.js';
import { DepartmentList, listDepartments } from './departments.js';

@Controller('departments')
@Access(['ADMIN'])
export class DepartmentsController {
  @Get()
  @Returns(DepartmentList)
  list(@CompanyDb() db: Database) {
    return listDepartments(db);
  }
}
