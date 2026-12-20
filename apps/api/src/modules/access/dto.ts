import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class CreateAccessKeyDto {
  @Transform(({ obj, key }) => obj[key])
  @IsString() @MinLength(1) @MaxLength(48)
  name!: string;

  @IsInt() @IsIn([7, 30, 90, 180])
  expiresInDays!: number;

  @Transform(({ obj, key }) => obj[key])
  @IsOptional() @IsBoolean()
  readOnly?: boolean;
}

export class IntrospectAccessKeyDto {
  @IsString() @MaxLength(128)
  token!: string;
}

export class AccessKeyStatusDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @IsUUID('4', { each: true })
  keyIds!: string[];
}
