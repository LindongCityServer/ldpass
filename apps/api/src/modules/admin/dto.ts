import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class AdminQqBindingsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  keyword?: string;

  @IsOptional()
  @IsIn(['c2c', 'group'])
  scope?: 'c2c' | 'group';

  @IsOptional()
  @IsIn(['active', 'revoked', 'all'])
  status?: 'active' | 'revoked' | 'all';
}

export class AdminUsersQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  keyword?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4)
  take?: string;
}

export class RejectUserDto {
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}

export class RejectUserAvatarChangeDto {
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}

export class RevertUserAvatarDto {
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}

export class ResetUserPinDto {
  @IsString()
  @Matches(/^\d{4,12}$/)
  pin!: string;
}

export class ResetUserPasswordDto {
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;

  @IsString()
  @Matches(/^\d{4,12}$/)
  secondFactor!: string;
}

export class AdminUserSensitiveActionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;

  @IsString()
  @Matches(/^\d{4,12}$/)
  secondFactor!: string;
}

export class UpdateUserRoleDto {
  @IsIn(['user', 'admin', 'super_admin'])
  role!: 'user' | 'admin' | 'super_admin';

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;

  @IsString()
  @Matches(/^\d{4,12}$/)
  secondFactor!: string;
}

export class AdminApiTokensQueryDto {
  @IsOptional()
  @IsIn(['self', 'all'])
  scope?: 'self' | 'all';

  @IsOptional()
  @IsString()
  @MaxLength(160)
  owner?: string;
}

export class CreateAdminApiTokenDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3650)
  expiresInDays?: number | null;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  ownerUserId?: string;
}

export class CreateClientApplicationDto {
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(80)
  clientId!: string;

  @IsArray()
  @IsString({ each: true })
  allowedRedirects!: string[];

  @IsArray()
  @IsString({ each: true })
  allowedOrigins!: string[];

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsUUID()
  providerId?: string | null;
}

export class UpdateClientApplicationDto {
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @IsArray()
  @IsString({ each: true })
  allowedRedirects!: string[];

  @IsArray()
  @IsString({ each: true })
  allowedOrigins!: string[];

  @IsBoolean()
  enabled!: boolean;

  @IsOptional()
  @IsUUID()
  providerId?: string | null;
}

export class CreateProviderClientApplicationDto {
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(80)
  clientId!: string;

  @IsArray()
  @IsString({ each: true })
  allowedRedirects!: string[];

  @IsArray()
  @IsString({ each: true })
  allowedOrigins!: string[];
}

export class UpdateProviderClientApplicationDto {
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @IsArray()
  @IsString({ each: true })
  allowedRedirects!: string[];

  @IsArray()
  @IsString({ each: true })
  allowedOrigins!: string[];
}
